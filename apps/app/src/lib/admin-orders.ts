/** Order actions shared by the board and the order detail page. Every change is audited. */
import { and, eq, ne } from 'drizzle-orm';
import { orders, type OrderStatus } from '@serranos/db/schema';
import { getDb } from './db';
import { audit } from './audit';
import { isAdmin, type SessionUser } from './auth';
import { fail, ok, str, type Flash } from './http';
import { getOrder, markPaidFromStripe, NEXT_STATUS, orderUrl, setOrderStatus, STATUS_LABEL } from './orders';
import { sendEmail } from './email';
import { orderReadyEmail } from './email-templates';
import { BUSY_FOR_MS, setSetting } from './settings';
import { clock } from './time';

/** Busy mode choices on the board, in extra minutes. 0 switches it off. */
export const BUSY_CHOICES = [10, 20, 30] as const;

/** Busy mode: every quoted pickup time gets longer for a while. Any staff member can flip it. */
async function setBusy(user: SessionUser, minutes: number): Promise<Flash> {
	const valid = minutes === 0 || (BUSY_CHOICES as readonly number[]).includes(minutes);
	if (!valid) return fail('Pick 10, 20 or 30 minutes.');
	const until = minutes ? Date.now() + BUSY_FOR_MS : 0;
	await setSetting('ordering', { busyMinutes: minutes, busyUntil: until });
	await audit(user, 'settings.busy', 'settings', 'ordering', { busyMinutes: minutes, busyUntil: until });
	return minutes
		? ok(`Busy mode on: pickup times +${minutes} min until ${clock(new Date(until))}.`)
		: ok('Busy mode off: back to normal pickup times.');
}

/** "Come and get it", for pickup orders that left an email. Never fails the status change. */
async function tellCustomerReady(order: { id: string; number: number; type: string; customerEmail: string | null; customerName: string }) {
	if (order.type !== 'pickup' || !order.customerEmail) return;
	try {
		await sendEmail({ to: order.customerEmail, ...orderReadyEmail({ number: order.number, name: order.customerName, url: orderUrl(order.id) }) });
	} catch (err) {
		console.error('ready email failed', order.id, err);
	}
}
import { getStripe } from './stripe';
import { settleQuietly } from './rewards';

export async function handleOrderAction(user: SessionUser, fd: FormData): Promise<Flash> {
	const intent = str(fd, 'intent', 20);
	if (intent === 'busy') return setBusy(user, Number(str(fd, 'minutes', 3)));
	const id = str(fd, 'id', 40);
	const found = await getOrder(id);
	if (!found) return fail('That order no longer exists.');
	const { order } = found;
	const db = getDb();

	switch (intent) {
		case 'advance': {
			const from = str(fd, 'from', 20) as OrderStatus;
			const to = NEXT_STATUS[from];
			if (!to) return fail('That order can’t move on from here.');
			const row = await setOrderStatus(id, to, from);
			if (!row) return fail(`#${order.number} was already moved by someone else. Refreshed.`);
			await audit(user, 'order.status', 'order', id, { from, to, number: order.number });
			if (to === 'ready') await tellCustomerReady(order);
			return ok(`#${order.number} → ${STATUS_LABEL[to]}${to === 'ready' && order.type === 'pickup' && order.customerEmail ? '. Customer emailed.' : ''}`);
		}
		case 'back': {
			const back: Partial<Record<OrderStatus, OrderStatus>> = { preparing: 'received', ready: 'preparing', completed: 'ready' };
			const to = back[order.status];
			if (!to) return fail('Nothing to undo.');
			await setOrderStatus(id, to, order.status);
			await audit(user, 'order.status', 'order', id, { from: order.status, to, number: order.number });
			return ok(`#${order.number} moved back to ${STATUS_LABEL[to]}`);
		}
		case 'cancel': {
			if (order.status === 'completed' || order.status === 'cancelled') return fail('That order is already closed.');
			// Still on the Stripe page: close it first, or they could pay for an order whose points
			// and code use were already given back (paying revives a cancelled order).
			if (order.status === 'pending_payment' && order.stripeSessionId) {
				const stripe = getStripe();
				const session = await stripe.checkout.sessions.retrieve(order.stripeSessionId).catch(() => null);
				if (session?.status === 'open') {
					await stripe.checkout.sessions.expire(session.id).catch((err) => console.error('expiring checkout failed', id, err));
				}
				const after = session && (await stripe.checkout.sessions.retrieve(session.id).catch(() => null));
				if (after?.status === 'complete') {
					await markPaidFromStripe(after);
					return fail(`#${order.number} was just paid by card, so it wasn’t cancelled.`);
				}
				if (after?.status === 'open') return fail(`Couldn’t close #${order.number}’s payment page. Try again in a moment.`);
			}
			const cancelled = await setOrderStatus(id, 'cancelled', order.status);
			if (!cancelled) return fail(`#${order.number} was just changed by someone else. Refreshed.`);
			await audit(user, 'order.cancel', 'order', id, { number: order.number, paid: order.paymentStatus === 'paid' });
			await settleQuietly(id);
			return ok(
				order.paymentStatus === 'paid' && order.paymentMethod === 'stripe'
					? `#${order.number} cancelled. It was paid by card: refund it from the order page.`
					: `#${order.number} cancelled.`,
			);
		}
		case 'paid': {
			const method = str(fd, 'method', 10) === 'card' ? 'card' : 'cash';
			const [row] = await db
				.update(orders)
				.set({ paymentStatus: 'paid', paymentMethod: method, paidAt: new Date() })
				// Not while a card payment is under way: they'd pay twice.
				.where(and(eq(orders.id, id), ne(orders.paymentStatus, 'paid'), ne(orders.status, 'pending_payment')))
				.returning();
			if (!row) return fail(order.status === 'pending_payment' ? `#${order.number} is waiting on card payment.` : `#${order.number} is already paid.`);
			await audit(user, 'order.paid', 'order', id, { method, number: order.number, totalCents: order.totalCents });
			await settleQuietly(id);
			return ok(`#${order.number} marked paid (${method}).`);
		}
		case 'refund': {
			if (!isAdmin(user)) return fail('Only an admin can refund.');
			if (order.paymentStatus !== 'paid') return fail('Only paid orders can be refunded.');
			if (order.paymentMethod === 'stripe') {
				if (!order.stripePaymentIntentId) return fail('No Stripe payment found for this order.');
				try {
					await getStripe().refunds.create({ payment_intent: order.stripePaymentIntentId }, { idempotencyKey: `refund-${order.id}` });
				} catch (err) {
					console.error('refund failed', err);
					return fail('Stripe refused the refund. Check the Stripe dashboard.');
				}
			}
			await db.update(orders).set({ paymentStatus: 'refunded', status: order.status === 'completed' ? 'completed' : 'cancelled' }).where(eq(orders.id, id));
			await audit(user, 'order.refund', 'order', id, { number: order.number, totalCents: order.totalCents, method: order.paymentMethod });
			await settleQuietly(id);
			return ok(
				order.paymentMethod === 'stripe'
					? `#${order.number} refunded to the customer’s card.`
					: `#${order.number} marked refunded. Hand back the ${order.paymentMethod}.`,
			);
		}
	}
	return fail('Unknown action.');
}

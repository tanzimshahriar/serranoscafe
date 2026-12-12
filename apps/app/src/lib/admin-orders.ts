/** Order actions shared by the board and the order detail page. Every change is audited. */
import { and, eq, ne } from 'drizzle-orm';
import { orders, type OrderStatus } from '@serranos/db/schema';
import { getDb } from './db';
import { audit } from './audit';
import { isAdmin, type SessionUser } from './auth';
import { fail, ok, str, type Flash } from './http';
import { getOrder, NEXT_STATUS, setOrderStatus, STATUS_LABEL } from './orders';
import { getStripe } from './stripe';
import { settleQuietly } from './rewards';

export async function handleOrderAction(user: SessionUser, fd: FormData): Promise<Flash> {
	const intent = str(fd, 'intent', 20);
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
			return ok(`#${order.number} → ${STATUS_LABEL[to]}`);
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
			await setOrderStatus(id, 'cancelled');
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
				.where(and(eq(orders.id, id), ne(orders.paymentStatus, 'paid')))
				.returning();
			if (!row) return fail(`#${order.number} is already paid.`);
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

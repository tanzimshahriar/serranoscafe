/**
 * Orders. Every price is read from the database at the moment of ordering: the browser only
 * ever sends item ids and quantities, never amounts.
 */
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import {
	counters,
	diningTables,
	menuItems,
	orderItems,
	orders,
	type Order,
	type OrderItem,
	type OrderSource,
	type OrderStatus,
	type OrderType,
	type PaymentMethod,
} from '@serranos/db/schema';
import { CURRENCY } from '@serranos/db/money';
import { optionsLabel, resolveOptions, type ChosenOption } from '@serranos/db/options';
import { PUBLIC_APP_URL } from 'astro:env/server';
import { audit } from './audit';
import { getDb } from './db';
import { serviceDate } from './time';
import { getStripe } from './stripe';
import { sendEmail } from './email';
import { orderEmail } from './email-templates';
import { getSetting, pickupEstimate } from './settings';
import { discountWrites, settleQuietly, type Discount } from './rewards';
import type { BatchItem } from 'drizzle-orm/batch';

export const MAX_LINES = 40;
export const MAX_QTY = 30;

/** A tip of `percent` on `cents`, to the nearest cent. The cart shows the same sum. */
export const tipFor = (cents: number, percent: number) => Math.round((cents * percent) / 100);

export interface CartLine {
	id: string;
	qty: number;
	note?: string;
	/** Option keys (`milk.oat`). Missing `one` choices get their default. */
	opts?: string[];
}

export interface PricedLine {
	menuItemId: string;
	name: string;
	/** The item's own price, before options. A free-item reward gives this much off. */
	basePriceCents: number;
	options: ChosenOption[] | null;
	/** Base price plus options. */
	unitPriceCents: number;
	quantity: number;
	note: string | null;
	lineTotalCents: number;
}

export type PriceResult =
	| { ok: true; lines: PricedLine[]; subtotalCents: number }
	| { ok: false; error: string; unavailable?: string[]; /** An item whose options need picking again. */ options?: string };

/** Prices a cart against the live menu. Rejects unknown, hidden and sold-out items and options. */
export async function priceCart(cart: CartLine[]): Promise<PriceResult> {
	if (!cart.length) return { ok: false, error: 'Your order is empty.' };
	if (cart.length > MAX_LINES) return { ok: false, error: 'That is a very big order. Please ask at the counter.' };

	const ids = [...new Set(cart.map((l) => l.id))];
	const rows = await getDb().select().from(menuItems).where(inArray(menuItems.id, ids));
	const byId = new Map(rows.map((r) => [r.id, r]));

	const unavailable: string[] = [];
	const lines: PricedLine[] = [];
	for (const line of cart) {
		const item = byId.get(line.id);
		if (!item || !item.published) {
			unavailable.push(item?.name ?? 'An item');
			continue;
		}
		if (!item.available) {
			unavailable.push(item.name);
			continue;
		}
		const opts = resolveOptions(item.name, item.options, line.opts);
		if (!opts.ok) return { ok: false, error: opts.error, options: line.id };
		const quantity = Math.min(MAX_QTY, Math.max(1, Math.floor(line.qty)));
		const unitPriceCents = item.priceCents + opts.extraCents;
		lines.push({
			menuItemId: item.id,
			name: item.name,
			basePriceCents: item.priceCents,
			options: opts.chosen.length ? opts.chosen : null,
			unitPriceCents,
			quantity,
			note: line.note?.trim().slice(0, 140) || null,
			lineTotalCents: unitPriceCents * quantity,
		});
	}
	if (unavailable.length) {
		return {
			ok: false,
			error: `${unavailable.join(', ')} ${unavailable.length === 1 ? 'is' : 'are'} sold out right now. We’ve taken ${unavailable.length === 1 ? 'it' : 'them'} out of your order.`,
			unavailable: cart.filter((l) => !byId.get(l.id)?.available || !byId.get(l.id)?.published).map((l) => l.id),
		};
	}
	return { ok: true, lines, subtotalCents: lines.reduce((n, l) => n + l.lineTotalCents, 0) };
}

/** Today's next ticket number. One atomic statement, so two tills never get the same number. */
async function nextOrderNumber(date: string): Promise<number> {
	const [row] = await getDb()
		.insert(counters)
		.values({ key: `order:${date}`, value: 1 })
		.onConflictDoUpdate({ target: counters.key, set: { value: sql`${counters.value} + 1` } })
		.returning({ value: counters.value });
	return row.value;
}

export async function findTableByToken(token: string) {
	if (!token || token.length > 64) return null;
	const [table] = await getDb()
		.select()
		.from(diningTables)
		.where(and(eq(diningTables.token, token), eq(diningTables.active, true)));
	return table ?? null;
}

/**
 * A table the customer picked from the list instead of scanning its QR code. Labels and ids are
 * not secret, so these orders are not proof that someone is sitting there: checkout makes them
 * pay up front.
 */
export async function findPickedTable(by: { id?: string; label?: string }) {
	const where = by.id ? eq(diningTables.id, by.id) : by.label ? eq(diningTables.label, by.label) : undefined;
	if (!where) return null;
	const [table] = await getDb()
		.select({ id: diningTables.id, label: diningTables.label })
		.from(diningTables)
		.where(and(where, eq(diningTables.active, true)));
	return table ?? null;
}

/** Active tables in display order, for the "which table?" picker. Labels only: never tokens. */
export async function listTablesForPicker() {
	return getDb()
		.select({ id: diningTables.id, label: diningTables.label })
		.from(diningTables)
		.where(eq(diningTables.active, true))
		.orderBy(asc(diningTables.sortOrder), asc(diningTables.label));
}

export interface NewOrder {
	type: OrderType;
	source: OrderSource;
	paymentMethod: PaymentMethod;
	/** Staff orders taken as cash/card are paid on the spot. */
	paid?: boolean;
	table?: { id: string; label: string } | null;
	customerName: string;
	customerPhone?: string | null;
	customerEmail?: string | null;
	notes?: string | null;
	userId?: string | null;
	/** Hash of the customer's device cookie (src/lib/device.ts). */
	deviceHash?: string | null;
	createdById?: string | null;
	lines: PricedLine[];
	subtotalCents: number;
	/** From `quoteDiscount`. Its code use and points are taken in the same batch as the order. */
	discount?: Discount | null;
	/** Card payments only. Worked out by checkout with `tipFor`. */
	tipCents?: number;
}

export async function createOrder(input: NewOrder): Promise<Order> {
	const db = getDb();
	const date = serviceDate();
	const number = await nextOrderNumber(date);
	const id = crypto.randomUUID();
	const now = new Date();
	const awaitingStripe = input.paymentMethod === 'stripe';
	const discountCents = Math.min(input.discount?.cents ?? 0, input.subtotalCents);
	const tipCents = Math.max(0, Math.floor(input.tipCents ?? 0));

	const [[order]] = (await db.batch([
		db
			.insert(orders)
			.values({
				id,
				number,
				serviceDate: date,
				type: input.type,
				source: input.source,
				status: awaitingStripe ? 'pending_payment' : 'received',
				paymentStatus: input.paid ? 'paid' : 'unpaid',
				paymentMethod: input.paymentMethod,
				paidAt: input.paid ? now : null,
				tableId: input.table?.id ?? null,
				tableLabel: input.table?.label ?? null,
				customerName: input.customerName,
				customerPhone: input.customerPhone || null,
				customerEmail: input.customerEmail || null,
				notes: input.notes || null,
				userId: input.userId ?? null,
				deviceHash: input.deviceHash ?? null,
				createdById: input.createdById ?? null,
				subtotalCents: input.subtotalCents,
				discountCents,
				discountLabel: input.discount?.label ?? null,
				offerId: input.discount?.offerId ?? null,
				rewardId: input.discount?.rewardId ?? null,
				tipCents,
				totalCents: input.subtotalCents - discountCents + tipCents,
			})
			.returning(),
		db.insert(orderItems).values(
			input.lines.map((l) => ({
				orderId: id,
				menuItemId: l.menuItemId,
				name: l.name,
				options: l.options,
				unitPriceCents: l.unitPriceCents,
				quantity: l.quantity,
				note: l.note,
				lineTotalCents: l.lineTotalCents,
			})),
		),
		// Refused by the database if the points or the code use aren't there any more: then no order.
		...discountWrites(input.discount, id, input.userId ?? null),
	] as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]])) as [Order[], ...unknown[]];
	if (order.paymentStatus === 'paid') await settleQuietly(order.id);
	return order;
}

export async function getOrder(id: string): Promise<{ order: Order; items: OrderItem[] } | null> {
	if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
	const db = getDb();
	const [[order], items] = await Promise.all([
		db.select().from(orders).where(eq(orders.id, id)),
		db.select().from(orderItems).where(eq(orderItems.orderId, id)).orderBy(asc(orderItems.id)),
	]);
	return order ? { order, items } : null;
}

/** The items of several orders at once, by order id: for "Order again" in order lists. */
export async function itemsByOrder(ids: string[]) {
	const out: Record<string, Pick<OrderItem, 'menuItemId' | 'name' | 'quantity' | 'note' | 'options'>[]> = {};
	if (!ids.length) return out;
	const rows = await getDb()
		.select({ orderId: orderItems.orderId, menuItemId: orderItems.menuItemId, name: orderItems.name, quantity: orderItems.quantity, note: orderItems.note, options: orderItems.options })
		.from(orderItems)
		.where(inArray(orderItems.orderId, ids))
		.orderBy(asc(orderItems.id));
	for (const { orderId, ...item } of rows) (out[orderId] ??= []).push(item);
	return out;
}

export const orderUrl = (id: string) => `${PUBLIC_APP_URL}/order/${id}`;

/* --------------------------------------------------------------- stripe */

/** Opens (or reopens) a Stripe Checkout session for an order still waiting on payment. */
export async function startCheckout(order: Order, items: Pick<OrderItem, 'name' | 'unitPriceCents' | 'quantity' | 'options'>[]): Promise<string> {
	const stripe = getStripe();

	if (order.stripeSessionId) {
		const existing = await stripe.checkout.sessions.retrieve(order.stripeSessionId);
		if (existing.status === 'open' && existing.url) return existing.url;
		if (existing.status === 'complete') return `${orderUrl(order.id)}?session_id=${existing.id}`;
	}

	// A discount goes to Stripe as a one-off coupon for exactly this order, so the card is charged
	// the order's total and the receipt still lists every item.
	const discounts =
		order.discountCents > 0
			? [
					{
						coupon: (
							await stripe.coupons.create(
								{ amount_off: order.discountCents, currency: CURRENCY, duration: 'once', max_redemptions: 1, name: (order.discountLabel ?? 'Discount').slice(0, 40) },
								{ idempotencyKey: `coupon-${order.id}` },
							)
						).id,
					},
				]
			: undefined;

	const session = await stripe.checkout.sessions.create(
		{
			mode: 'payment',
			discounts,
			currency: CURRENCY,
			line_items: [
				...items.map((i) => ({
					quantity: i.quantity,
					price_data: {
						currency: CURRENCY,
						unit_amount: i.unitPriceCents,
						// The receipt shows what was picked: "Flat white (Oat · Large)".
						product_data: { name: (i.options?.length ? `${i.name} (${optionsLabel(i.options)})` : i.name).slice(0, 250) },
					},
				})),
				...(order.tipCents > 0 ? [{ quantity: 1, price_data: { currency: CURRENCY, unit_amount: order.tipCents, product_data: { name: 'Tip for the team' } } }] : []),
			],
			customer_email: order.customerEmail || undefined,
			client_reference_id: order.id,
			metadata: { orderId: order.id, number: String(order.number) },
			payment_intent_data: {
				description: `Serranos order #${order.number}${order.tableLabel ? ` · table ${order.tableLabel}` : ' · pickup'}`,
				metadata: { orderId: order.id },
			},
			success_url: `${orderUrl(order.id)}?session_id={CHECKOUT_SESSION_ID}`,
			cancel_url: `${orderUrl(order.id)}?cancelled=1`,
			expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
		},
		{ idempotencyKey: `checkout-${order.id}-${order.stripeSessionId ?? 'first'}` },
	);
	await getDb().update(orders).set({ stripeSessionId: session.id }).where(eq(orders.id, order.id));
	return session.url!;
}

/**
 * Marks an order paid once Stripe confirms it. Called by the webhook and by the success page
 * (whichever arrives first); the `ne(paid)` guard makes the second call a no-op.
 */
export async function markPaidFromStripe(session: {
	id: string;
	client_reference_id: string | null;
	metadata?: Record<string, string> | null;
	payment_status: string;
	amount_total: number | null;
	currency: string | null;
	payment_intent: string | { id: string } | null;
}): Promise<Order | null> {
	if (session.payment_status !== 'paid') return null;
	const orderId = session.client_reference_id ?? session.metadata?.orderId;
	if (!orderId) return null;
	const found = await getOrder(orderId);
	if (!found) return null;
	const { order } = found;

	if (session.amount_total !== order.totalCents || session.currency !== CURRENCY) {
		console.error('stripe amount mismatch', { orderId, expected: order.totalCents, got: session.amount_total });
		await audit(STRIPE_ACTOR, 'order.stripe_mismatch', 'order', orderId, { number: order.number, expected: order.totalCents, got: session.amount_total, currency: session.currency });
		return null;
	}

	const [updated] = await getDb()
		.update(orders)
		.set({
			paymentStatus: 'paid',
			paidAt: new Date(),
			status: order.status === 'pending_payment' || order.status === 'cancelled' ? 'received' : order.status,
			stripeSessionId: session.id,
			stripePaymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id,
		})
		.where(and(eq(orders.id, orderId), ne(orders.paymentStatus, 'paid')))
		.returning();

	if (updated) {
		await audit(STRIPE_ACTOR, 'order.paid', 'order', orderId, { method: 'stripe', number: order.number, totalCents: order.totalCents });
		await settleQuietly(orderId);
		await sendOrderConfirmation(updated, found.items);
	}
	return updated ?? order;
}

/** An abandoned Stripe session: the order never reached the kitchen, so cancel it. */
export async function expireCheckout(sessionId: string) {
	const rows = await getDb()
		.update(orders)
		.set({ status: 'cancelled' })
		.where(and(eq(orders.stripeSessionId, sessionId), eq(orders.status, 'pending_payment')))
		.returning({ id: orders.id, number: orders.number });
	for (const r of rows) {
		await audit(STRIPE_ACTOR, 'order.checkout_expired', 'order', r.id, { number: r.number });
		await settleQuietly(r.id);
	}
}

/**
 * Card payment couldn't start (Stripe down or refusing): turn a waiting order into a normal
 * pay-at-the-counter ticket so it still reaches the kitchen. Only touches orders still waiting.
 * A tip chosen for the card is dropped: at the counter they can tip in person.
 */
export async function payAtCounterInstead(orderId: string): Promise<Order | null> {
	const [row] = await getDb()
		.update(orders)
		.set({ paymentMethod: 'counter', status: 'received', tipCents: 0, totalCents: sql`${orders.totalCents} - ${orders.tipCents}` })
		.where(and(eq(orders.id, orderId), eq(orders.status, 'pending_payment'), ne(orders.paymentStatus, 'paid')))
		.returning();
	if (row) await audit(null, 'order.payment_fallback', 'order', orderId, { number: row.number });
	return row ?? null;
}

/** A refund made in Stripe (here or in the Stripe dashboard). */
export async function markRefundedFromStripe(paymentIntentId: string) {
	const rows = await getDb()
		.update(orders)
		.set({ paymentStatus: 'refunded' })
		.where(and(eq(orders.stripePaymentIntentId, paymentIntentId), ne(orders.paymentStatus, 'refunded')))
		.returning({ id: orders.id, number: orders.number, totalCents: orders.totalCents });
	for (const r of rows) {
		await audit(STRIPE_ACTOR, 'order.refund', 'order', r.id, { number: r.number, totalCents: r.totalCents, method: 'stripe' });
		await settleQuietly(r.id);
	}
}

/** How Stripe shows up in order timelines. */
const STRIPE_ACTOR = { id: 'stripe', email: 'Stripe' };

export async function sendOrderConfirmation(order: Order, items?: OrderItem[]) {
	if (!order.customerEmail) return;
	try {
		const lines = items ?? (await getOrder(order.id))?.items ?? [];
		const pickupMinutes = pickupEstimate(await getSetting('ordering'));
		await sendEmail({
			to: order.customerEmail,
			...orderEmail({
				number: order.number,
				type: order.type,
				tableLabel: order.tableLabel,
				items: lines,
				discountCents: order.discountCents,
				discountLabel: order.discountLabel,
				tipCents: order.tipCents,
				totalCents: order.totalCents,
				paid: order.paymentStatus === 'paid',
				pickupMinutes,
				url: orderUrl(order.id),
			}),
		});
	} catch (err) {
		console.error('order email failed', order.id, err);
	}
}

/* --------------------------------------------------------------- status */

/** The kitchen's flow. Anything can be cancelled until it is completed. */
export const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
	received: 'preparing',
	preparing: 'ready',
	ready: 'completed',
};

export const STATUS_LABEL: Record<OrderStatus, string> = {
	pending_payment: 'Awaiting payment',
	received: 'New',
	preparing: 'Preparing',
	ready: 'Ready',
	completed: 'Completed',
	cancelled: 'Cancelled',
};

export const ADVANCE_LABEL: Partial<Record<OrderStatus, string>> = {
	received: 'Start preparing',
	preparing: 'Mark ready',
	ready: 'Complete',
};

export async function setOrderStatus(id: string, to: OrderStatus, from?: OrderStatus) {
	const where = from ? and(eq(orders.id, id), eq(orders.status, from)) : eq(orders.id, id);
	const [row] = await getDb()
		.update(orders)
		.set({ status: to, ...(to === 'completed' && { completedAt: new Date() }) })
		.where(where)
		.returning();
	return row ?? null;
}

/**
 * Places a customer order. Called by the cart over fetch; always answers JSON.
 * Prices come from the database, never from the request.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { createOrder, findPickedTable, findTableByToken, MAX_LINES, MAX_QTY, orderUrl, priceCart, sendOrderConfirmation, startCheckout } from '../lib/orders';
import { getSetting } from '../lib/settings';
import { stripeConfigured } from '../lib/stripe';
import { throttle } from '../lib/throttle';
import { EMAIL_RE, requestSubscription } from '../lib/newsletter';

const Cart = z
	.array(z.object({ id: z.uuid(), qty: z.number().int().min(1).max(MAX_QTY), note: z.string().max(140).optional() }))
	.min(1)
	.max(MAX_LINES);

const Body = z.object({
	type: z.enum(['dine_in', 'pickup']),
	/** The QR token: proof the customer scanned the code on the table. */
	table: z.string().max(64).optional(),
	/** A table picked by number. Not proof of anything, so it must pay up front. */
	tableId: z.uuid().optional(),
	name: z.string().trim().min(1, 'Tell us your name.').max(60),
	phone: z
		.string()
		.trim()
		.max(20)
		.regex(/^[+\d\s()-]*$/, 'That phone number doesn’t look right.')
		.optional(),
	email: z
		.string()
		.trim()
		.toLowerCase()
		.max(254)
		.refine((v) => !v || EMAIL_RE.test(v), 'That email doesn’t look right.')
		.optional(),
	notes: z.string().trim().max(500).optional(),
	payment: z.enum(['stripe', 'counter']),
	newsletter: z.literal('on').optional(),
	cart: z.string().max(20_000),
});

const json = (data: unknown, status = 200) =>
	new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const POST: APIRoute = async ({ request, clientAddress, locals }) => {
	if (!(await throttle('checkout', clientAddress, 15, 600))) {
		return json({ error: 'Too many orders from this device. Please ask at the counter.' }, 429);
	}

	const form = Object.fromEntries(await request.formData());
	const parsed = Body.safeParse(form);
	if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? 'Please check your details.' }, 400);
	const input = parsed.data;

	let cart;
	try {
		cart = Cart.parse(JSON.parse(input.cart));
	} catch {
		return json({ error: 'Your order didn’t come through properly. Please try again.' }, 400);
	}

	const ordering = await getSetting('ordering');
	const dineIn = input.type === 'dine_in';
	if (!ordering.enabled || (dineIn ? !ordering.tableEnabled : !ordering.pickupEnabled)) {
		return json({ error: ordering.pausedMessage || 'We’ve paused orders for the moment. Please order at the counter.' }, 409);
	}

	const qrTable = dineIn && input.table ? await findTableByToken(input.table) : null;
	const table = qrTable ?? (dineIn && input.tableId ? await findPickedTable({ id: input.tableId }) : null);
	if (dineIn && !table) {
		return json({ error: input.table ? 'We couldn’t find your table. Please scan the QR code again.' : 'We couldn’t find that table. Please pick it again.' }, 400);
	}
	if (!dineIn && !input.phone) return json({ error: 'Add a mobile number so we can reach you about your pickup.' }, 400);

	// Pickup and picked tables pay up front. Only a scanned QR code (proof the customer is at the
	// table) may choose to pay at the counter; otherwise anyone could send unpaid orders to a table.
	const payment = qrTable ? input.payment : 'stripe';
	if (payment === 'stripe' && !stripeConfigured()) {
		return json(
			{
				error: qrTable
					? 'Card payment isn’t available right now. Choose “Pay at the counter”.'
					: dineIn
						? 'Card payment isn’t available right now. Scan the QR code on your table to pay at the counter.'
						: 'Online payment isn’t available right now.',
			},
			503,
		);
	}

	const priced = await priceCart(cart);
	if (!priced.ok) return json({ error: priced.error, unavailable: priced.unavailable }, 409);

	const order = await createOrder({
		type: input.type,
		// 'table' = scanned the QR code; a picked table counts as an online order.
		source: qrTable ? 'table' : 'online',
		paymentMethod: payment,
		table: table && { id: table.id, label: table.label },
		customerName: input.name,
		customerPhone: input.phone,
		customerEmail: input.email,
		notes: input.notes,
		userId: locals.user?.id ?? null,
		lines: priced.lines,
		subtotalCents: priced.subtotalCents,
	});

	if (input.newsletter && input.email) {
		await requestSubscription({ email: input.email, name: input.name, source: 'checkout', userId: locals.user?.id }).catch((err) =>
			console.error('newsletter from checkout failed', err),
		);
	}

	const summary = { id: order.id, number: order.number };
	if (payment === 'counter') {
		await sendOrderConfirmation(order);
		return json({ redirect: orderUrl(order.id), order: summary });
	}

	try {
		const url = await startCheckout(order, priced.lines);
		return json({ redirect: url, order: summary });
	} catch (err) {
		console.error('stripe checkout failed', order.id, err);
		return json({ error: 'We couldn’t open the payment page. Please try again in a moment.' }, 502);
	}
};

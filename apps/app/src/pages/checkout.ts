/**
 * Places a customer order. Called by the cart over fetch; always answers JSON.
 * Prices come from the database, never from the request.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { createOrder, findPickedTable, payAtCounterInstead, findTableByToken, MAX_LINES, MAX_QTY, orderUrl, priceCart, sendOrderConfirmation, startCheckout, tipFor } from '../lib/orders';
import { getSettings } from '../lib/settings';
import { closedMessage, orderWindow } from '../lib/hours';
import { stripeConfigured } from '../lib/stripe';
import { throttle } from '../lib/throttle';
import { ensureDevice } from '../lib/device';
import { EMAIL_RE, requestSubscription } from '../lib/newsletter';
import { discountRefusal, quoteDiscount } from '../lib/rewards';

const Cart = z
	.array(
		z.object({
			id: z.uuid(),
			qty: z.number().int().min(1).max(MAX_QTY),
			note: z.string().max(140).optional(),
			opts: z.array(z.string().max(80)).max(40).optional(),
		}),
	)
	.min(1)
	.max(MAX_LINES);

const Body = z.object({
	type: z.enum(['dine_in', 'pickup']),
	/** The QR token: proof the customer scanned the code on the table. */
	table: z.string().max(64).optional(),
	/** A table picked by number. Not proof of anything, so it must pay up front. */
	tableId: z.uuid({ error: 'We couldn’t find that table. Please pick it again.' }).optional(),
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
	/** A promo code, or a reward to spend points on. One or the other; checked again here. */
	code: z.string().trim().max(40).optional(),
	reward: z.union([z.uuid(), z.literal('')]).optional(),
	/** Tip, in percent. Only one of the admin's choices counts, and only when paying by card. */
	tip: z.coerce.number().int().min(0).max(100).optional(),
	cart: z.string().max(20_000),
});

const json = (data: unknown, status = 200) =>
	new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const POST: APIRoute = async ({ request, clientAddress, locals, cookies }) => {
	if (!(await throttle('checkout', clientAddress, 15, 600))) {
		return json({ error: 'Too many orders from this device. Please ask at the counter.' }, 429);
	}

	const form: Record<string, FormDataEntryValue | undefined> = Object.fromEntries(await request.formData());
	// The cart's "Where's this going?" dropdown: "pickup" or a table id picked from the list.
	if (typeof form.where === 'string' && form.where) {
		form.type = form.where === 'pickup' ? 'pickup' : 'dine_in';
		form.tableId = form.where === 'pickup' ? undefined : form.where;
		delete form.table;
	}
	delete form.where;
	const parsed = Body.safeParse(form);
	if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? 'Please check your details.' }, 400);
	const input = parsed.data;

	let cart;
	try {
		cart = Cart.parse(JSON.parse(input.cart));
	} catch {
		return json({ error: 'Your order didn’t come through properly. Please try again.' }, 400);
	}

	const { ordering, hours } = await getSettings(['ordering', 'hours']);
	const dineIn = input.type === 'dine_in';
	if (!ordering.enabled || (dineIn ? !ordering.tableEnabled : !ordering.pickupEnabled)) {
		return json({ error: ordering.pausedMessage || 'We’ve paused orders for the moment. Please order at the counter.' }, 409);
	}
	// Checked here as well as on the menu: a page left open past closing must not get an order in.
	const now = orderWindow(hours);
	if (!now.open) return json({ error: closedMessage(now) }, 409);

	const qrTable = dineIn && input.table ? await findTableByToken(input.table) : null;
	const table = qrTable ?? (dineIn && input.tableId ? await findPickedTable({ id: input.tableId }) : null);
	if (dineIn && !table) {
		return json({ error: input.table ? 'We couldn’t find your table. Please scan the QR code again.' : 'We couldn’t find that table. Please pick it again.' }, 400);
	}
	if (!dineIn && !input.phone) return json({ error: 'Add a mobile number so we can reach you about your pickup.' }, 400);

	const priced = await priceCart(cart);
	if (!priced.ok) return json({ error: priced.error, unavailable: priced.unavailable, reselect: priced.options }, 409);

	const quote = await quoteDiscount({
		code: input.code,
		rewardId: input.reward || null,
		lines: priced.lines,
		subtotalCents: priced.subtotalCents,
		user: locals.user,
	});
	if (!quote.ok) return json({ error: quote.error, discount: true }, 409);
	const dueCents = priced.subtotalCents - (quote.discount?.cents ?? 0);

	// Card first: pickup and picked tables pay up front, and only a scanned QR code (proof the
	// customer is at the table) may choose the counter. If card payment isn't available, the order
	// is still taken and paid at the counter: a lost sale is worse than an unpaid ticket staff can see.
	const wantsCard = qrTable ? input.payment === 'stripe' : true;
	// Nothing left to pay (a reward or code covered it all): straight to the kitchen, already settled.
	const covered = dueCents === 0;
	const payment = covered ? 'reward' : wantsCard && stripeConfigured() ? 'stripe' : 'counter';
	// Tips are taken by card only: at the counter people tip in person. Worked out here, from the
	// amount due, never from a figure the browser sends.
	const tipPercent = input.tip ?? 0;
	const tipCents = payment === 'stripe' && ordering.tipsEnabled && ordering.tipPercents.includes(tipPercent) ? tipFor(dueCents, tipPercent) : 0;

	let order;
	try {
		order = await createOrder({
			type: input.type,
			// 'table' = scanned the QR code; a picked table counts as an online order.
			source: qrTable ? 'table' : 'online',
			paymentMethod: payment,
			table: table && { id: table.id, label: table.label },
			customerName: input.name,
			customerPhone: input.phone,
			customerEmail: input.email,
			notes: input.notes,
			// Signed in: the order is the account's from the start (from the session, never the form).
			userId: locals.user?.id ?? null,
			// Guest or not: remembered on this browser, so it can be found again after closing the tab.
			deviceHash: await ensureDevice(cookies),
			lines: priced.lines,
			subtotalCents: priced.subtotalCents,
			discount: quote.discount,
			tipCents,
			paid: covered,
		});
	} catch (err) {
		// Lost a race for the last code use or the same points: the database refused, nothing was taken.
		const refused = discountRefusal(err);
		if (refused) return json({ error: refused, discount: true }, 409);
		throw err;
	}

	if (input.newsletter && input.email) {
		await requestSubscription({ email: input.email, name: input.name, source: 'checkout', userId: locals.user?.id }).catch((err) =>
			console.error('newsletter from checkout failed', err),
		);
	}

	const summary = { id: order.id, number: order.number };
	if (payment !== 'stripe') {
		await sendOrderConfirmation(order);
		return json({ redirect: orderUrl(order.id), order: summary });
	}

	try {
		const url = await startCheckout(order, priced.lines);
		return json({ redirect: url, order: summary });
	} catch (err) {
		// Stripe is down or refused: keep the order and send it to the kitchen as pay at the counter.
		console.error('stripe checkout failed, taking the order as pay at the counter', order.id, err);
		const taken = await payAtCounterInstead(order.id);
		if (!taken) return json({ error: 'We couldn’t open the payment page. Please try again in a moment.' }, 502);
		await sendOrderConfirmation(taken);
		return json({ redirect: `${orderUrl(order.id)}?card=unavailable`, order: summary });
	}
};

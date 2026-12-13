/**
 * Prices the cart with a code or reward, so the cart can show the discount before checkout.
 * Read-only: nothing is reserved here, and checkout works the whole thing out again.
 */
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { MAX_LINES, MAX_QTY, priceCart } from '../../lib/orders';
import { quoteDiscount } from '../../lib/rewards';
import { throttle } from '../../lib/throttle';

const Body = z.object({
	code: z.string().trim().max(40).optional(),
	reward: z.union([z.uuid(), z.literal('')]).optional(),
	cart: z.string().max(20_000),
});
const Cart = z
	.array(z.object({ id: z.uuid(), qty: z.number().int().min(1).max(MAX_QTY), opts: z.array(z.string().max(80)).max(40).optional() }).loose())
	.min(1)
	.max(MAX_LINES);

const json = (data: unknown, status = 200) =>
	new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const POST: APIRoute = async ({ request, clientAddress, locals }) => {
	// Generous for real use, tight enough that guessing codes is pointless.
	if (!(await throttle('quote', clientAddress, 40, 600))) return json({ error: 'Too many tries. Please wait a few minutes.' }, 429);

	const parsed = Body.safeParse(Object.fromEntries(await request.formData()));
	if (!parsed.success) return json({ error: 'That code isn’t valid.' }, 400);
	let cart;
	try {
		cart = Cart.parse(JSON.parse(parsed.data.cart));
	} catch {
		return json({ error: 'Your order is empty.' }, 400);
	}
	const priced = await priceCart(cart);
	if (!priced.ok) return json({ error: priced.error }, 409);
	const quote = await quoteDiscount({
		code: parsed.data.code,
		rewardId: parsed.data.reward || null,
		lines: priced.lines,
		subtotalCents: priced.subtotalCents,
		user: locals.user,
	});
	if (!quote.ok) return json({ error: quote.error }, 409);
	const cents = quote.discount?.cents ?? 0;
	return json({ subtotalCents: priced.subtotalCents, discountCents: cents, totalCents: priced.subtotalCents - cents, label: quote.discount?.label ?? null });
};

/**
 * Stripe → us. Signature-verified, and each event id is recorded so a redelivery is a no-op.
 * Subscribe to: checkout.session.completed, checkout.session.async_payment_succeeded,
 * checkout.session.expired, charge.refunded.
 */
import type { APIRoute } from 'astro';
import { eq } from 'drizzle-orm';
import { orders, stripeEvents } from '@serranos/db/schema';
import { STRIPE_WEBHOOK_SECRET } from 'astro:env/server';
import { getDb } from '../../../lib/db';
import { cryptoProvider, getStripe } from '../../../lib/stripe';
import { expireCheckout, markPaidFromStripe } from '../../../lib/orders';

export const POST: APIRoute = async ({ request }) => {
	if (!STRIPE_WEBHOOK_SECRET) return new Response('Webhook not configured', { status: 503 });
	const signature = request.headers.get('stripe-signature');
	if (!signature) return new Response('Missing signature', { status: 400 });

	const payload = await request.text();
	let event;
	try {
		event = await getStripe().webhooks.constructEventAsync(payload, signature, STRIPE_WEBHOOK_SECRET, undefined, cryptoProvider);
	} catch {
		return new Response('Bad signature', { status: 400 });
	}

	const db = getDb();
	const [fresh] = await db.insert(stripeEvents).values({ id: event.id, type: event.type }).onConflictDoNothing().returning();
	if (!fresh) return new Response('Already handled', { status: 200 });

	try {
		switch (event.type) {
			case 'checkout.session.completed':
			case 'checkout.session.async_payment_succeeded':
				await markPaidFromStripe(event.data.object);
				break;
			case 'checkout.session.expired':
				await expireCheckout(event.data.object.id);
				break;
			case 'charge.refunded': {
				const charge = event.data.object;
				const pi = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
				if (pi && charge.refunded) {
					await db.update(orders).set({ paymentStatus: 'refunded' }).where(eq(orders.stripePaymentIntentId, pi));
				}
				break;
			}
		}
	} catch (err) {
		// Let Stripe retry: forget we saw it.
		await db.delete(stripeEvents).where(eq(stripeEvents.id, event.id));
		console.error('stripe webhook failed', event.type, err);
		return new Response('Handler failed', { status: 500 });
	}
	return new Response('ok', { status: 200 });
};

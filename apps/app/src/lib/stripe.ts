/** Stripe with the fetch HTTP client and Web Crypto, so the same code runs on Workers. */
import Stripe from 'stripe';
import { STRIPE_SECRET_KEY } from 'astro:env/server';

let client: Stripe | undefined;

export const stripeConfigured = () => Boolean(STRIPE_SECRET_KEY);

export function getStripe(): Stripe {
	if (!STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is not set');
	return (client ??= new Stripe(STRIPE_SECRET_KEY, {
		httpClient: Stripe.createFetchHttpClient(),
		maxNetworkRetries: 2,
		appInfo: { name: 'Serranos ordering' },
	}));
}

export const cryptoProvider = Stripe.createSubtleCryptoProvider();

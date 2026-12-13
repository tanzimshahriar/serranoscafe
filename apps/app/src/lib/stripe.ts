/** Stripe with the fetch HTTP client and Web Crypto, so the same code runs on Workers. */
import Stripe from 'stripe';
import { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET } from 'astro:env/server';

let client: Stripe | undefined;

export const stripeConfigured = () => Boolean(STRIPE_SECRET_KEY);

/** For the admin's Connections panel: what's set up, and whether real money moves. */
export const stripeHealth = () => ({
	key: Boolean(STRIPE_SECRET_KEY),
	webhook: Boolean(STRIPE_WEBHOOK_SECRET),
	/** sk_test_ / rk_test_: checkout works, but no card is really charged. */
	testMode: /^(sk|rk)_test_/.test(STRIPE_SECRET_KEY ?? ''),
});

export function getStripe(): Stripe {
	if (!STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is not set');
	return (client ??= new Stripe(STRIPE_SECRET_KEY, {
		httpClient: Stripe.createFetchHttpClient(),
		maxNetworkRetries: 2,
		appInfo: { name: 'Serranos ordering' },
	}));
}

export const cryptoProvider = Stripe.createSubtleCryptoProvider();

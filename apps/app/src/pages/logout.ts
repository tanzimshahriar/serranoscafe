import type { APIRoute } from 'astro';
import { auth, forwardCookies } from '../lib/auth';

export const POST: APIRoute = async ({ request, redirect }) => {
	const out = new Response(null, redirect('/login', 303));
	// Shared devices: forget this browser's cart, saved details and recent-order links on sign-out.
	// The device cookie stays, but signed-out it only shows guest orders, never the account's.
	out.headers.set('clear-site-data', '"storage"');
	try {
		const { headers } = await auth.api.signOut({ headers: request.headers, returnHeaders: true });
		forwardCookies(headers, out.headers);
	} catch {
		// Already signed out.
	}
	return out;
};

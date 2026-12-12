import type { APIRoute } from 'astro';
import { auth, forwardCookies } from '../lib/auth';

export const POST: APIRoute = async ({ request, redirect }) => {
	const out = new Response(null, redirect('/login', 303));
	try {
		const { headers } = await auth.api.signOut({ headers: request.headers, returnHeaders: true });
		forwardCookies(headers, out.headers);
	} catch {
		// Already signed out.
	}
	return out;
};

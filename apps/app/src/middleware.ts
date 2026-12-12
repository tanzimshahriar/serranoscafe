import { defineMiddleware } from 'astro:middleware';
import { auth, forwardCookies, isAdmin, isStaff, type SessionUser } from './lib/auth';
import { claimDeviceOrders } from './lib/device';

/** Routes that need to know who is signed in. Everything else (the menu, order pages) never reads a session, so it can be cached. */
const SESSION_ROUTES = /^\/(admin|account|orders|login|signup|forgot|reset|checkout|api\/me|api\/quote)(\/|$)/;
/** Where a signed-in customer lands (after sign-in or sign-up): claim this browser's guest orders. */
const CLAIM_ROUTES = /^\/(account|orders)\/?$/;
/**
 * Inside /admin, these are for admins only. Staff get the order board, orders and sold-out toggles.
 * Reports (revenue), customers, rewards, offers and order exports (contact details in bulk) are admin-only too.
 */
const ADMIN_ONLY = /^\/admin\/(tables|website|newsletter|team|settings|reports|customers|rewards|offers|orders\/export)(\/|\.|$)/;

const SECURITY_HEADERS: Record<string, string> = {
	'x-content-type-options': 'nosniff',
	'referrer-policy': 'strict-origin-when-cross-origin',
	'x-frame-options': 'DENY',
	'cross-origin-opener-policy': 'same-origin',
	'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(self "https://checkout.stripe.com")',
};

export const onRequest = defineMiddleware(async (ctx, next) => {
	ctx.locals.user = null;
	const path = ctx.url.pathname;
	let authHeaders: Headers | null = null;

	if (SESSION_ROUTES.test(path)) {
		const { headers, response } = await auth.api.getSession({ headers: ctx.request.headers, returnHeaders: true });
		authHeaders = headers;
		if (response?.user) {
			const u = response.user as typeof response.user & { role?: string };
			ctx.locals.user = { id: u.id, name: u.name, email: u.email, role: (u.role ?? 'customer') as SessionUser['role'] };
		}
	}

	if (ctx.locals.user && CLAIM_ROUTES.test(path) && ctx.request.method === 'GET') {
		await claimDeviceOrders(ctx.locals.user, ctx.cookies).catch((err) => console.error('claiming device orders failed', err));
	}

	if (path.startsWith('/admin')) {
		const user = ctx.locals.user;
		if (!user) return ctx.redirect(`/login?next=${encodeURIComponent(path + ctx.url.search)}`, 303);
		if (!isStaff(user) || (ADMIN_ONLY.test(path) && !isAdmin(user))) {
			return new Response('You don’t have access to this page.', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } });
		}
	}

	let res = await next();
	try {
		res.headers.set('x-content-type-options', 'nosniff');
	} catch {
		// Some responses (e.g. Response.redirect) have immutable headers.
		res = new Response(res.body, res);
	}

	for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!res.headers.has(k)) res.headers.set(k, v);
	if (!import.meta.env.DEV) res.headers.set('strict-transport-security', 'max-age=63072000; includeSubDomains; preload');
	if (authHeaders) {
		forwardCookies(authHeaders, res.headers);
		// Personal pages must never land in a shared cache.
		res.headers.set('cache-control', 'private, no-store');
	}
	return res;
});

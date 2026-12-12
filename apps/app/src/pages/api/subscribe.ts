/**
 * Newsletter sign-up from the static website's footer. JSON only (so browsers preflight it),
 * and CORS is open to the website's origin alone.
 */
import type { APIRoute } from 'astro';
import { PUBLIC_SITE_URL } from 'astro:env/server';
import { EMAIL_RE, requestSubscription } from '../../lib/newsletter';
import { throttle } from '../../lib/throttle';

const allowedOrigins = new Set([new URL(PUBLIC_SITE_URL).origin, new URL(PUBLIC_SITE_URL.replace('://', '://www.')).origin]);

function cors(request: Request): Record<string, string> {
	const origin = request.headers.get('origin');
	return origin && allowedOrigins.has(origin)
		? {
				'access-control-allow-origin': origin,
				'access-control-allow-methods': 'POST',
				'access-control-allow-headers': 'content-type',
				'access-control-max-age': '86400',
				vary: 'origin',
			}
		: {};
}

const json = (request: Request, data: unknown, status = 200) =>
	new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors(request) } });

export const OPTIONS: APIRoute = ({ request }) => new Response(null, { status: 204, headers: cors(request) });

export const POST: APIRoute = async ({ request, clientAddress }) => {
	const origin = request.headers.get('origin');
	if (origin && !allowedOrigins.has(origin) && origin !== new URL(request.url).origin) return json(request, { error: 'Forbidden' }, 403);
	if (!(request.headers.get('content-type') ?? '').includes('application/json')) return json(request, { error: 'Send JSON' }, 415);

	let body: { email?: unknown; name?: unknown; company?: unknown };
	try {
		body = await request.json();
	} catch {
		return json(request, { error: 'Bad request' }, 400);
	}
	// Honeypot: real people never fill the hidden "company" field.
	if (typeof body.company === 'string' && body.company) return json(request, { ok: true });

	const email = typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 254) : '';
	if (!EMAIL_RE.test(email)) return json(request, { error: 'That email doesn’t look right.' }, 400);
	if (!(await throttle('subscribe', clientAddress, 6, 3600))) return json(request, { error: 'Too many tries. Please try later.' }, 429);

	try {
		await requestSubscription({ email, name: typeof body.name === 'string' ? body.name.slice(0, 60) : null, source: 'website' });
	} catch (err) {
		console.error('subscribe failed', err);
		return json(request, { error: 'We couldn’t sign you up just now. Please try again.' }, 502);
	}
	return json(request, { ok: true });
};

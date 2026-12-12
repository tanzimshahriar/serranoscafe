/**
 * RFC 8058 one-click unsubscribe. Gmail, Apple Mail and others POST here straight from the
 * inbox's "Unsubscribe" button, with no cookies and no page in between.
 */
import type { APIRoute } from 'astro';
import { unsubscribe } from '../../lib/newsletter';

export const POST: APIRoute = async ({ url }) => {
	const token = url.searchParams.get('t') ?? '';
	if (token && token.length <= 64) await unsubscribe(token);
	// Always 200: never reveal whether a token exists.
	return new Response('Unsubscribed', { status: 200, headers: { 'cache-control': 'no-store' } });
};

/**
 * "This browser" for guest orders. Checkout gives the browser a random 256-bit token in an
 * httpOnly cookie (scripts can't read it, other sites can't send it on a POST) and stores only its
 * SHA-256 on the order. That lets a guest see their orders again after closing the tab, and lets
 * them claim those orders when they sign up or sign in.
 *
 * Claiming is deliberately strict, so an order can never end up on the wrong account:
 * - the browser must hold the cookie the order was placed with (proof it is the same browser);
 * - the order must not belong to anyone yet (one atomic UPDATE … WHERE user_id IS NULL, so it
 *   can never move from one account to another, even with two sign-ins racing);
 * - the email typed at checkout, if any, must be the account's email;
 * - only customer accounts claim (staff signing in on a shared cafe device never do).
 */
import type { AstroCookies } from 'astro';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { orders } from '@serranos/db/schema';
import { getDb } from './db';
import type { SessionUser } from './auth';
import { settleQuietly } from './rewards';

const PROD = !import.meta.env.DEV;
/** `__Host-` pins the cookie to this exact host over HTTPS, with no Domain and Path=/. */
export const DEVICE_COOKIE = PROD ? '__Host-serranos_device' : 'serranos_device';
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const YEAR = 60 * 60 * 24 * 400;

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function hashDevice(token: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`serranos-device:${token}`));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The browser's device token, if it has a well-formed one. */
export function readDevice(cookies: AstroCookies): string | null {
	const value = cookies.get(DEVICE_COOKIE)?.value;
	return value && TOKEN.test(value) ? value : null;
}

/** The browser's device hash, creating the cookie on first order. Call before sending the response. */
export async function ensureDevice(cookies: AstroCookies): Promise<string> {
	let token = readDevice(cookies);
	if (!token) {
		token = b64url(crypto.getRandomValues(new Uint8Array(32)));
		cookies.set(DEVICE_COOKIE, token, { httpOnly: true, secure: PROD, sameSite: 'lax', path: '/', maxAge: YEAR });
	}
	return hashDevice(token);
}

/** Links this browser's guest orders to a customer account. Returns how many were linked. */
export async function claimDeviceOrders(user: SessionUser, cookies: AstroCookies): Promise<number> {
	if (user.role !== 'customer') return 0;
	const token = readDevice(cookies);
	if (!token) return 0;
	const deviceHash = await hashDevice(token);
	const rows = await getDb()
		.update(orders)
		.set({ userId: user.id })
		.where(
			and(
				eq(orders.deviceHash, deviceHash),
				isNull(orders.userId),
				or(isNull(orders.customerEmail), eq(sql`lower(${orders.customerEmail})`, user.email.toLowerCase())),
			),
		)
		.returning({ id: orders.id });
	// Paid orders the guest just brought into their account earn their points now.
	for (const r of rows) await settleQuietly(r.id);
	return rows.length;
}

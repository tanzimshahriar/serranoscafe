/**
 * Resend over plain fetch (no SDK), so it runs on Node and Workers alike.
 * Without RESEND_API_KEY in development, emails are printed to the console instead.
 */
import { EMAIL_FROM, EMAIL_REPLY_TO, RESEND_API_KEY } from 'astro:env/server';

export interface Email {
	to: string;
	subject: string;
	html: string;
	text: string;
	headers?: Record<string, string>;
}

const API = 'https://api.resend.com';
const from = () => EMAIL_FROM || 'Serranos Cafe <onboarding@resend.dev>';

const payload = (e: Email) => ({
	from: from(),
	to: [e.to],
	subject: e.subject,
	html: e.html,
	text: e.text,
	headers: e.headers,
	reply_to: EMAIL_REPLY_TO || undefined,
});

/** For the admin's Connections panel. Resend's shared test sender only delivers to the account owner. */
export const emailHealth = () => ({ key: Boolean(RESEND_API_KEY), ownSender: Boolean(EMAIL_FROM) && !/@resend\.dev>?$/i.test(EMAIL_FROM ?? '') });

/** True with a Resend key; in development, emails print to the terminal instead. */
export const emailConfigured = () => Boolean(RESEND_API_KEY) || import.meta.env.DEV;

class ResendError extends Error {
	constructor(
		readonly status: number,
		detail: string,
	) {
		super(`Resend ${status}: ${detail.slice(0, 300)}`);
	}
}

async function post(path: string, body: string, idempotencyKey?: string) {
	const res = await fetch(`${API}${path}`, {
		method: 'POST',
		headers: {
			authorization: `Bearer ${RESEND_API_KEY}`,
			'content-type': 'application/json',
			...(idempotencyKey && { 'idempotency-key': idempotencyKey }),
		},
		body,
		signal: AbortSignal.timeout(15_000),
	});
	if (!res.ok) throw new ResendError(res.status, await res.text().catch(() => ''));
	return res.json();
}

/**
 * One retry after a short pause for rate limits (429), server errors and network failures,
 * but only when an idempotency key makes a repeat safe. Other 4xx answers are final.
 */
async function call(path: string, body: unknown, idempotencyKey?: string) {
	const json = JSON.stringify(body);
	try {
		return await post(path, json, idempotencyKey);
	} catch (err) {
		const retryable = !(err instanceof ResendError) || err.status === 429 || err.status >= 500;
		if (!idempotencyKey || !retryable) throw err;
		await new Promise((resolve) => setTimeout(resolve, 1200));
		return post(path, json, idempotencyKey);
	}
}

export async function sendEmail(email: Email): Promise<void> {
	if (!RESEND_API_KEY) {
		if (import.meta.env.DEV) {
			console.info(`\n✉︎  [dev email] to ${email.to}: ${email.subject}\n${email.text}\n`);
			return;
		}
		throw new Error('RESEND_API_KEY is not set');
	}
	await call('/emails', payload(email));
}

/** Up to 100 emails in one request. The idempotency key makes a retried batch a no-op at Resend. */
export async function sendBatch(emails: Email[], idempotencyKey: string): Promise<void> {
	if (!emails.length) return;
	if (emails.length > 100) throw new Error('Resend batches hold at most 100 emails');
	if (!RESEND_API_KEY) {
		if (import.meta.env.DEV) {
			console.info(`\n✉︎  [dev batch] ${emails.length} emails: ${emails[0].subject}\n`);
			return;
		}
		throw new Error('RESEND_API_KEY is not set');
	}
	await call('/emails/batch', emails.map(payload), idempotencyKey);
}

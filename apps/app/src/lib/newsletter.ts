/**
 * Newsletter list with double opt-in. Public sign-ups land as `pending` and get a confirmation
 * email; only `subscribed` addresses receive campaigns. Every campaign email carries a personal
 * unsubscribe link plus RFC 8058 one-click headers (Gmail / Apple Mail "Unsubscribe" button).
 */
import { and, asc, count, eq, gt } from 'drizzle-orm';
import { campaigns, subscribers, type SubscriberSource } from '@serranos/db/schema';
import { randomToken } from '@serranos/db/tokens';
import { PUBLIC_APP_URL } from 'astro:env/server';
import { getDb } from './db';
import { sendBatch, sendEmail, type Email } from './email';
import { campaignEmail, confirmSubscriptionEmail } from './email-templates';

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
export const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

const confirmUrl = (token: string) => `${PUBLIC_APP_URL}/newsletter/confirm?t=${encodeURIComponent(token)}`;
export const unsubscribeUrl = (token: string) => `${PUBLIC_APP_URL}/unsubscribe?t=${encodeURIComponent(token)}`;
const oneClickUrl = (token: string) => `${PUBLIC_APP_URL}/api/unsubscribe?t=${encodeURIComponent(token)}`;

/** Don't send a second confirmation to the same address within this window. */
const RESEND_CONFIRM_AFTER_MS = 10 * 60 * 1000;

/**
 * Public sign-up. Always resolves the same way whatever the address's state, so the form
 * can't be used to find out who is on the list.
 */
export async function requestSubscription(input: { email: string; name?: string | null; source: SubscriberSource; userId?: string | null }) {
	const db = getDb();
	const email = normalizeEmail(input.email);
	if (!EMAIL_RE.test(email)) throw new Error('invalid email');

	const [existing] = await db.select().from(subscribers).where(eq(subscribers.email, email));
	if (existing?.status === 'subscribed') return;
	if (existing?.confirmSentAt && Date.now() - existing.confirmSentAt.getTime() < RESEND_CONFIRM_AFTER_MS) return;

	const token = existing?.token ?? randomToken();
	if (existing) {
		await db
			.update(subscribers)
			.set({
				status: 'pending',
				name: input.name || existing.name,
				userId: input.userId ?? existing.userId,
				confirmSentAt: new Date(),
			})
			.where(eq(subscribers.id, existing.id));
	} else {
		await db
			.insert(subscribers)
			.values({ email, name: input.name || null, source: input.source, token, userId: input.userId ?? null, confirmSentAt: new Date() })
			.onConflictDoNothing();
	}
	await sendEmail({ to: email, ...confirmSubscriptionEmail({ confirmUrl: confirmUrl(token), name: input.name }) });
}

export async function confirmSubscription(token: string) {
	const db = getDb();
	const [row] = await db.select().from(subscribers).where(eq(subscribers.token, token));
	if (!row) return null;
	if (row.status !== 'subscribed') {
		await db
			.update(subscribers)
			.set({ status: 'subscribed', confirmedAt: new Date(), unsubscribedAt: null })
			.where(eq(subscribers.id, row.id));
	}
	return row;
}

export async function unsubscribe(token: string) {
	const db = getDb();
	const [row] = await db.select().from(subscribers).where(eq(subscribers.token, token));
	if (!row) return null;
	if (row.status !== 'unsubscribed') {
		await db.update(subscribers).set({ status: 'unsubscribed', unsubscribedAt: new Date() }).where(eq(subscribers.id, row.id));
	}
	return row;
}

export async function subscriberStats() {
	const rows = await getDb().select({ status: subscribers.status, n: count() }).from(subscribers).groupBy(subscribers.status);
	const get = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
	return { subscribed: get('subscribed'), pending: get('pending'), unsubscribed: get('unsubscribed') };
}

/* -------------------------------------------------------------- sending */

const BATCH = 100;

function campaignMessage(c: { subject: string; preheader: string | null; body: string }, to: string, token: string): Email {
	return {
		to,
		...campaignEmail({ subject: c.subject, preheader: c.preheader, body: c.body, unsubscribeUrl: unsubscribeUrl(token) }),
		headers: {
			'List-Unsubscribe': `<${oneClickUrl(token)}>`,
			'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
		},
	};
}

export async function sendTest(campaignId: string, to: string) {
	const [c] = await getDb().select().from(campaigns).where(eq(campaigns.id, campaignId));
	if (!c) throw new Error('campaign not found');
	const msg = campaignMessage(c, to, 'test-preview');
	await sendEmail({ ...msg, subject: `[Test] ${msg.subject}` });
}

/**
 * Sends (or resumes) a campaign in batches of 100 until done or the time budget runs out.
 * Progress is saved after every batch, and each batch carries an idempotency key, so a
 * timeout or a double click never sends anyone the same email twice.
 */
export async function sendCampaign(campaignId: string, budgetMs = 45_000) {
	const db = getDb();
	const started = Date.now();
	let [c] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
	if (!c) throw new Error('campaign not found');
	if (c.status === 'sent') return c;

	if (c.status === 'draft') {
		const [{ n }] = await db.select({ n: count() }).from(subscribers).where(eq(subscribers.status, 'subscribed'));
		[c] = await db
			.update(campaigns)
			.set({ status: 'sending', recipientCount: n, sentCount: 0, failedCount: 0, cursor: null })
			.where(and(eq(campaigns.id, campaignId), eq(campaigns.status, 'draft')))
			.returning();
		if (!c) throw new Error('campaign is already sending');
	}

	while (Date.now() - started < budgetMs) {
		const batch = await db
			.select({ id: subscribers.id, email: subscribers.email, token: subscribers.token })
			.from(subscribers)
			.where(c.cursor ? and(eq(subscribers.status, 'subscribed'), gt(subscribers.id, c.cursor)) : eq(subscribers.status, 'subscribed'))
			.orderBy(asc(subscribers.id))
			.limit(BATCH);

		if (!batch.length) {
			[c] = await db.update(campaigns).set({ status: 'sent', sentAt: new Date() }).where(eq(campaigns.id, campaignId)).returning();
			return c;
		}

		let sent = batch.length;
		let failed = 0;
		try {
			await sendBatch(
				batch.map((s) => campaignMessage(c, s.email, s.token)),
				`campaign-${campaignId}-${c.cursor ?? 'start'}`,
			);
		} catch (err) {
			console.error('campaign batch failed', campaignId, err);
			sent = 0;
			failed = batch.length;
		}
		[c] = await db
			.update(campaigns)
			.set({ cursor: batch[batch.length - 1].id, sentCount: c.sentCount + sent, failedCount: c.failedCount + failed })
			.where(eq(campaigns.id, campaignId))
			.returning();
		// Resend allows a couple of requests a second.
		await new Promise((r) => setTimeout(r, 550));
	}
	return c;
}

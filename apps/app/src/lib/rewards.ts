/**
 * Rewards (points) and offers (promo codes).
 *
 * Money rules, all enforced on the server:
 * - One discount per order: a code or a reward, never both.
 * - The discount is worked out here from the live order, never taken from the browser.
 * - Spending points, using a code and placing the order happen in one atomic batch. The database
 *   refuses overspent points (trigger `points_no_overdraw`), a code past its use limit (CHECK
 *   `offers_uses_cap`) and a second use of a once-each code (unique index), so a race between two
 *   orders can never get more than was allowed: the losing order is simply not created.
 * - Points are earned on what was actually paid, once per order, and only by customer accounts.
 *   A cancelled or refunded order gives back the points it spent and the code use it took, and
 *   takes back the points it earned. `settleOrder` does all of that and is safe to call any number
 *   of times.
 */
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { menuItems, offerRedemptions, offers, orders, pointsLedger, rewards, user as users, type Offer, type PointReason } from '@serranos/db/schema';
import { formatMoney } from '@serranos/db/money';
import { getDb } from './db';
import { getSetting } from './settings';
import type { SessionUser } from './auth';
import type { PricedLine } from './orders';

export interface Discount {
	cents: number;
	/** Snapshot for receipts, e.g. "Code WELCOME10" or "Reward: Free coffee". */
	label: string;
	offerId?: string;
	/** Once-per-customer offers record who used them. */
	onceFor?: string;
	rewardId?: string;
	points?: number;
}

export const CODE_RE = /^[A-Z0-9_-]{3,24}$/;
export const normalizeCode = (s: string) => s.trim().toUpperCase().replace(/\s+/g, '');

/** Whole points for an amount paid: floor(dollars × rate). Integer maths, no float drift. */
export const pointsFor = (cents: number, perDollar: number) => Math.max(0, Math.floor((cents * perDollar) / 100));

export const canCollectPoints = (u: Pick<SessionUser, 'role'> | null | undefined): u is SessionUser => u?.role === 'customer';

/* ----------------------------------------------------------------- offers */

export type OfferState = 'active' | 'off' | 'scheduled' | 'ended' | 'used_up';

export function offerState(o: Offer, now = new Date()): OfferState {
	if (!o.active) return 'off';
	if (o.startsAt && o.startsAt > now) return 'scheduled';
	if (o.endsAt && o.endsAt <= now) return 'ended';
	if (o.maxUses !== null && o.uses >= o.maxUses) return 'used_up';
	return 'active';
}

export const OFFER_STATE_LABEL: Record<OfferState, string> = {
	active: 'Live',
	off: 'Off',
	scheduled: 'Scheduled',
	ended: 'Ended',
	used_up: 'All used',
};

export function offerAmount(o: Pick<Offer, 'kind' | 'value'>, subtotalCents: number) {
	const cents = o.kind === 'percent' ? Math.floor((subtotalCents * Math.min(100, o.value)) / 100) : o.value;
	return Math.max(0, Math.min(cents, subtotalCents));
}

export const describeOffer = (o: Pick<Offer, 'kind' | 'value' | 'minSpendCents'>) =>
	`${o.kind === 'percent' ? `${o.value}% off` : `${formatMoney(o.value)} off`}${o.minSpendCents ? ` orders over ${formatMoney(o.minSpendCents)}` : ''}`;

/* ---------------------------------------------------------------- quoting */

export type Quote = { ok: true; discount: Discount | null } | { ok: false; error: string };

/** Works out the discount for an order already priced by `priceCart`. Read-only. */
export async function quoteDiscount(opts: {
	code?: string | null;
	rewardId?: string | null;
	lines: PricedLine[];
	subtotalCents: number;
	user: SessionUser | null;
}): Promise<Quote> {
	const code = opts.code ? normalizeCode(opts.code) : '';
	if (code && opts.rewardId) return { ok: false, error: 'One offer per order: use either a code or a reward.' };
	if (code) return quoteCode(code, opts.subtotalCents, opts.user);
	if (opts.rewardId) return quoteReward(opts.rewardId, opts.lines, opts.subtotalCents, opts.user);
	return { ok: true, discount: null };
}

async function quoteCode(code: string, subtotalCents: number, user: SessionUser | null): Promise<Quote> {
	const unknown: Quote = { ok: false, error: 'That code isn’t valid.' };
	if (!CODE_RE.test(code)) return unknown;
	const db = getDb();
	const [offer] = await db.select().from(offers).where(eq(offers.code, code));
	if (!offer) return unknown;
	const state = offerState(offer);
	if (state === 'off') return unknown;
	if (state === 'scheduled') return { ok: false, error: 'That code isn’t on yet.' };
	if (state === 'ended') return { ok: false, error: 'That code has expired.' };
	if (state === 'used_up') return { ok: false, error: 'That code has been used up.' };
	if (subtotalCents < offer.minSpendCents) return { ok: false, error: `That code is for orders over ${formatMoney(offer.minSpendCents)}.` };

	if (offer.oncePerCustomer) {
		if (!canCollectPoints(user)) return { ok: false, error: 'Sign in to use that code: it’s one per customer.' };
		const [used] = await db
			.select({ id: offerRedemptions.id })
			.from(offerRedemptions)
			.where(and(eq(offerRedemptions.offerId, offer.id), eq(offerRedemptions.userId, user.id)));
		if (used) return { ok: false, error: 'You’ve already used that code.' };
	}

	const cents = offerAmount(offer, subtotalCents);
	if (cents <= 0) return { ok: false, error: 'That code doesn’t take anything off this order.' };
	return {
		ok: true,
		discount: { cents, label: `Code ${offer.code}`, offerId: offer.id, onceFor: offer.oncePerCustomer ? user!.id : undefined },
	};
}

async function quoteReward(rewardId: string, lines: PricedLine[], subtotalCents: number, user: SessionUser | null): Promise<Quote> {
	if (!canCollectPoints(user)) return { ok: false, error: 'Sign in to use your rewards.' };
	if (!/^[0-9a-f-]{36}$/i.test(rewardId)) return { ok: false, error: 'That reward isn’t available.' };
	const loyalty = await getSetting('loyalty');
	if (!loyalty.enabled) return { ok: false, error: 'Rewards are paused at the moment.' };
	const [[reward], points] = await Promise.all([getDb().select().from(rewards).where(eq(rewards.id, rewardId)), pointsBalance(user.id)]);
	if (!reward?.active) return { ok: false, error: 'That reward isn’t available.' };
	if (points < reward.pointsCost) return { ok: false, error: `You need ${reward.pointsCost - points} more points for that reward.` };

	let cents = 0;
	if (reward.kind === 'item') {
		const line = reward.menuItemId ? lines.find((l) => l.menuItemId === reward.menuItemId) : undefined;
		if (!line) return { ok: false, error: `Add ${reward.name.replace(/^free\s+/i, '')} to your order to use this reward.` };
		// The item itself: options (oat milk, extra shot) are still paid for.
		cents = line.basePriceCents;
	} else {
		cents = reward.amountCents ?? 0;
	}
	cents = Math.min(cents, subtotalCents);
	if (cents <= 0) return { ok: false, error: 'That reward isn’t available.' };
	return { ok: true, discount: { cents, label: `Reward: ${reward.name}`, rewardId: reward.id, points: reward.pointsCost } };
}

/** The writes that go in the same batch as a new order using `discount`. */
export function discountWrites(discount: Discount | null | undefined, orderId: string, userId: string | null): BatchItem<'sqlite'>[] {
	if (!discount) return [];
	const db = getDb();
	const writes: BatchItem<'sqlite'>[] = [];
	if (discount.offerId) {
		writes.push(db.update(offers).set({ uses: sql`${offers.uses} + 1` }).where(eq(offers.id, discount.offerId)));
		writes.push(db.insert(offerRedemptions).values({ offerId: discount.offerId, orderId, userId: discount.onceFor ?? null }));
	}
	if (discount.rewardId && discount.points) {
		if (!userId) throw new Error('reward without a customer');
		writes.push(db.insert(pointsLedger).values({ userId, delta: -discount.points, reason: 'redeem', orderId }));
	}
	return writes;
}

/** Turns a refused batch into what the customer should hear, or null if it was something else. */
export function discountRefusal(err: unknown): string | null {
	let text = '';
	for (let e: unknown = err, i = 0; e && i < 5; e = (e as { cause?: unknown }).cause, i++) text += ` ${String((e as Error).message ?? e)}`;
	if (text.includes('points_insufficient')) return 'You don’t have enough points for that reward any more.';
	if (text.includes('offers_uses_cap')) return 'That code has just been used up.';
	if (text.includes('offer_redemptions.offer_id')) return 'You’ve already used that code.';
	return null;
}

/* ---------------------------------------------------------------- settling */

/**
 * Brings an order's points and code use in line with its state. Idempotent: each (order, reason)
 * ledger row can exist once, so retries and duplicate webhooks change nothing.
 */
export async function settleOrder(orderId: string): Promise<void> {
	const db = getDb();
	const [row] = await db
		.select({ userId: orders.userId, status: orders.status, paymentStatus: orders.paymentStatus, totalCents: orders.totalCents, tipCents: orders.tipCents, role: users.role })
		.from(orders)
		.leftJoin(users, eq(users.id, orders.userId))
		.where(eq(orders.id, orderId));
	if (!row) return;
	const now = Date.now();
	const undone = row.status === 'cancelled' || row.paymentStatus === 'refunded';

	if (undone) {
		await db.batch([
			// Give the code use back (if this order took one), then drop the redemption.
			db.run(sql`UPDATE offers SET uses = uses - 1 WHERE id = (SELECT offer_id FROM offer_redemptions WHERE order_id = ${orderId})`),
			db.run(sql`DELETE FROM offer_redemptions WHERE order_id = ${orderId}`),
			// Points spent on it come back; points earned on it go.
			db.run(sql`INSERT INTO points_ledger (id, user_id, delta, reason, order_id, created_at)
				SELECT ${crypto.randomUUID()}, user_id, -delta, 'return', order_id, ${now} FROM points_ledger
				WHERE order_id = ${orderId} AND reason = 'redeem' ON CONFLICT DO NOTHING`),
			db.run(sql`INSERT INTO points_ledger (id, user_id, delta, reason, order_id, created_at)
				SELECT ${crypto.randomUUID()}, user_id, -delta, 'reverse', order_id, ${now} FROM points_ledger
				WHERE order_id = ${orderId} AND reason = 'earn' ON CONFLICT DO NOTHING`),
		]);
		return;
	}

	if (row.paymentStatus !== 'paid' || !row.userId || row.role !== 'customer') return;
	const loyalty = await getSetting('loyalty');
	if (!loyalty.enabled) return;
	// Tips go to the team, so they earn nothing.
	const earned = pointsFor(row.totalCents - row.tipCents, loyalty.pointsPerDollar);
	if (earned <= 0) return;
	await db.insert(pointsLedger).values({ userId: row.userId, delta: earned, reason: 'earn', orderId }).onConflictDoNothing();
}

/** Never throws: a points hiccup must not fail a payment or a status change. */
export const settleQuietly = (orderId: string) => settleOrder(orderId).catch((err) => console.error('settling points failed', orderId, err));

/* ------------------------------------------------------------------ points */

export async function pointsBalance(userId: string): Promise<number> {
	const [row] = await getDb()
		.select({ n: sql<number>`coalesce(sum(${pointsLedger.delta}), 0)` })
		.from(pointsLedger)
		.where(eq(pointsLedger.userId, userId));
	return Number(row?.n ?? 0);
}

/** Welcome points for a new customer account. Once per account (partial unique index). */
export async function awardSignupBonus(userId: string) {
	const loyalty = await getSetting('loyalty');
	if (!loyalty.enabled || loyalty.signupBonus <= 0) return;
	await getDb().insert(pointsLedger).values({ userId, delta: loyalty.signupBonus, reason: 'signup' }).onConflictDoNothing();
}

/** An admin's manual change. Refused (by the trigger) if it would take the balance below zero. */
export async function adjustPoints(userId: string, delta: number, note: string, actorId: string): Promise<{ ok: true } | { ok: false; error: string }> {
	try {
		await getDb().insert(pointsLedger).values({ userId, delta, reason: 'adjust', note, actorId });
		return { ok: true };
	} catch (err) {
		if (discountRefusal(err)) return { ok: false, error: 'That would take their points below zero.' };
		throw err;
	}
}

export async function activeRewards() {
	return getDb()
		.select({
			id: rewards.id,
			name: rewards.name,
			description: rewards.description,
			pointsCost: rewards.pointsCost,
			kind: rewards.kind,
			amountCents: rewards.amountCents,
			itemName: menuItems.name,
		})
		.from(rewards)
		.leftJoin(menuItems, eq(menuItems.id, rewards.menuItemId))
		.where(eq(rewards.active, true))
		.orderBy(asc(rewards.pointsCost), asc(rewards.sortOrder));
}

/** What a signed-in customer sees: their balance and what they can spend it on. */
export async function rewardsSummary(user: SessionUser | null) {
	const loyalty = await getSetting('loyalty');
	if (!loyalty.enabled) return { enabled: false as const };
	const [points, list] = await Promise.all([canCollectPoints(user) ? pointsBalance(user.id) : Promise.resolve(0), activeRewards()]);
	return {
		enabled: true as const,
		member: canCollectPoints(user),
		points,
		pointsPerDollar: loyalty.pointsPerDollar,
		signupBonus: loyalty.signupBonus,
		rewards: list.map((r) => ({ id: r.id, name: r.name, description: r.description, pointsCost: r.pointsCost, affordable: points >= r.pointsCost })),
	};
}

export const REASON_LABEL: Record<PointReason, string> = {
	earn: 'Earned',
	redeem: 'Spent',
	return: 'Given back',
	reverse: 'Taken back',
	signup: 'Welcome bonus',
	adjust: 'Adjusted',
};

export async function pointsHistory(userId: string, limit = 20) {
	return getDb()
		.select({
			id: pointsLedger.id,
			delta: pointsLedger.delta,
			reason: pointsLedger.reason,
			note: pointsLedger.note,
			createdAt: pointsLedger.createdAt,
			orderId: pointsLedger.orderId,
			orderNumber: orders.number,
		})
		.from(pointsLedger)
		.leftJoin(orders, eq(orders.id, pointsLedger.orderId))
		.where(eq(pointsLedger.userId, userId))
		.orderBy(desc(pointsLedger.createdAt))
		.limit(limit);
}

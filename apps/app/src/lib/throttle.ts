/**
 * Fixed-window rate limits for public endpoints, stored in the database so they hold across
 * every serverless instance. One atomic upsert per check.
 */
import { lt, sql } from 'drizzle-orm';
import { throttles } from '@serranos/db/schema';
import { getDb } from './db';
import { sha256 } from './crypto';

/** Returns true if the request is allowed. */
export async function throttle(scope: string, subject: string, limit: number, windowSeconds: number): Promise<boolean> {
	const db = getDb();
	const now = Date.now();
	const resetAt = now + windowSeconds * 1000;
	const key = `${scope}:${(await sha256(subject)).slice(0, 32)}`;
	const [row] = await db
		.insert(throttles)
		.values({ key, count: 1, resetAt })
		.onConflictDoUpdate({
			target: throttles.key,
			set: {
				count: sql`CASE WHEN ${throttles.resetAt} < ${now} THEN 1 ELSE ${throttles.count} + 1 END`,
				resetAt: sql`CASE WHEN ${throttles.resetAt} < ${now} THEN ${resetAt} ELSE ${throttles.resetAt} END`,
			},
		})
		.returning({ count: throttles.count });

	// Now and then, sweep windows that ended more than a day ago.
	if (Math.random() < 0.01) await db.delete(throttles).where(lt(throttles.resetAt, now - 86_400_000));

	return row.count <= limit;
}

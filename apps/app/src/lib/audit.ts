import { auditLog } from '@serranos/db/schema';
import { getDb } from './db';
import type { SessionUser } from './auth';

/** Records who did what. Never throws: a failed audit write must not fail the action itself. */
export async function audit(
	actor: Pick<SessionUser, 'id' | 'email'> | null,
	action: string,
	entity: string,
	entityId?: string | null,
	detail?: unknown,
) {
	try {
		await getDb()
			.insert(auditLog)
			.values({ actorId: actor?.id, actorEmail: actor?.email, action, entity, entityId: entityId ?? null, detail: detail ?? null });
	} catch (err) {
		console.error('audit write failed', action, err);
	}
}

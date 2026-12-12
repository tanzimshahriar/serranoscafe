import { createDb, type Db } from '@serranos/db/client';
import { TURSO_AUTH_TOKEN, TURSO_DATABASE_URL } from 'astro:env/server';

let db: Db | undefined;

/** One client per server instance. On Cloudflare this becomes `createD1Db(locals.runtime.env.DB)`. */
export function getDb(): Db {
	if (db) return db;
	if (!TURSO_DATABASE_URL && !import.meta.env.DEV) throw new Error('TURSO_DATABASE_URL is not set');
	db = createDb({
		url: TURSO_DATABASE_URL || new URL('../../../../.data/serranos.db', import.meta.url).href,
		authToken: TURSO_AUTH_TOKEN,
	});
	return db;
}

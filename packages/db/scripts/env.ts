import { createDb, dbConfigFromEnv } from '../src/client.ts';

/** Local development falls back to a SQLite file at <repo>/.data/serranos.db. */
export function scriptDb() {
	const config = dbConfigFromEnv(process.env) ?? {
		url: new URL('../../../.data/serranos.db', import.meta.url).href,
	};
	console.log(`→ database: ${config.url.replace(/\?.*$/, '')}`);
	return { db: createDb(config), config };
}

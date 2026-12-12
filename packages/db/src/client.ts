/**
 * Database connection. Every query in the project is written against `Db`, the driver-neutral
 * async SQLite type, so swapping Turso for Cloudflare D1 is one function:
 *
 *   import { drizzle } from 'drizzle-orm/d1';
 *   export const createD1Db = (binding: D1Database) => drizzle(binding, { schema });
 */
import { createClient } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import * as schema from './schema.ts';

/** Async SQLite plus `batch()`: the API that both the libSQL (Turso) and D1 drivers share. */
export type Db = BaseSQLiteDatabase<'async', any, typeof schema> & Pick<LibSQLDatabase<typeof schema>, 'batch'>;

export interface DbConfig {
	/** `libsql://…turso.io` in production, `file:…` for local development. */
	url: string;
	authToken?: string;
}

/** Reads TURSO_DATABASE_URL / DATABASE_URL (and the matching auth token) from an env object. */
export function dbConfigFromEnv(env: Record<string, string | undefined>): DbConfig | undefined {
	const url = env.TURSO_DATABASE_URL || env.DATABASE_URL;
	if (!url) return undefined;
	return { url, authToken: env.TURSO_AUTH_TOKEN || env.DATABASE_AUTH_TOKEN || undefined };
}

export function createDb(config: DbConfig): Db {
	const client = createClient({ url: config.url, authToken: config.authToken });
	return drizzle(client, { schema }) as unknown as Db;
}

export { schema };

/** Applies every pending migration in ./migrations. Safe to run on every deploy. */
import { mkdirSync } from 'node:fs';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { dbConfigFromEnv } from '../src/client.ts';

const config = dbConfigFromEnv(process.env) ?? { url: new URL('../../../.data/serranos.db', import.meta.url).href };
if (config.url.startsWith('file:')) mkdirSync(new URL('../../../.data/', import.meta.url), { recursive: true });
console.log(`→ migrating ${config.url.replace(/\?.*$/, '')}`);
const db = drizzle(createClient(config));
await migrate(db, { migrationsFolder: new URL('../migrations', import.meta.url).pathname });
console.log('✓ migrations applied');

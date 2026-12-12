import { defineConfig } from 'drizzle-kit';

import { existsSync } from 'node:fs';

if (existsSync('../../.env')) process.loadEnvFile('../../.env');

export default defineConfig({
	dialect: 'turso',
	schema: './src/schema.ts',
	// Plain SQL files. Cloudflare D1 applies the same folder with `wrangler d1 migrations apply`.
	out: './migrations',
	dbCredentials: {
		url: process.env.TURSO_DATABASE_URL || process.env.DATABASE_URL || 'file:../../.data/serranos.db',
		authToken: process.env.TURSO_AUTH_TOKEN || process.env.DATABASE_AUTH_TOKEN,
	},
});

## Project layout

npm workspaces monorepo: `apps/web` (static website), `apps/app` (ordering app + admin, server output on Vercel), `packages/db` (Drizzle schema, migrations, seed), `packages/brand` (tokens, fonts, logo, icons, photos). One `.env` at the repo root serves all of them. See README.md.

- Keep database code portable between Turso (libSQL) and Cloudflare D1: integer cents, `db.batch()` instead of transactions, no driver-specific SQL.
- Admin pages never poll. Data refreshes on reload or the Refresh button.
- Schema change: edit `packages/db/src/schema.ts`, then `npm run db:generate` and `npm run db:migrate`.

## Development

Run `astro` commands from inside `apps/web` (port 4321) or `apps/app` (port 4322).

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)

/**
 * The menu, read from the database at build time, so the site always shows what the admin
 * last published. The ordering app's admin triggers a rebuild whenever the menu changes.
 *
 * - Database configured (TURSO_DATABASE_URL): read it. If it can't be reached the build fails
 *   on purpose; Vercel keeps the previous deployment live rather than publishing old prices.
 * - No database (local development): the original menu in @serranos/db/static-menu.
 */
import { existsSync } from 'node:fs';
import { createDb, dbConfigFromEnv } from '@serranos/db/client';
import { getMenu } from '@serranos/db/menu';
import { staticMenu, tagLabels, formatPrice, type MenuItem, type MenuSection, type Tag } from '@serranos/db/static-menu';
import { photos } from '@serranos/brand/photos';

export { tagLabels, formatPrice, type MenuItem, type MenuSection, type Tag };

async function load(): Promise<MenuSection[]> {
	const env = { ...process.env, ...import.meta.env } as Record<string, string | undefined>;
	let config = dbConfigFromEnv(env);
	// In local dev, use the app's SQLite file if it exists.
	const localFile = new URL('../../../../.data/serranos.db', import.meta.url);
	if (!config && import.meta.env.DEV && existsSync(localFile)) config = { url: localFile.href };
	if (!config) return staticMenu;

	const sections = await getMenu(createDb(config));
	return sections.map((section) => ({
		id: section.slug,
		title: section.title,
		kicker: section.kicker,
		filterable: section.filterable,
		items: section.items.map((item) => ({
			name: item.name,
			price: item.priceCents / 100,
			pricePrefix: item.pricePrefix ?? undefined,
			description: item.description ?? undefined,
			tags: item.tags.length ? item.tags : undefined,
			badge: item.badge ?? undefined,
			photo: !item.imageUrl && item.photoKey && item.photoKey in photos ? item.photoKey : undefined,
			image: item.imageUrl ? { url: item.imageUrl, focus: item.imageFocus ?? undefined } : undefined,
		})),
	}));
}

export const menu: MenuSection[] = await load();

/**
 * The menu as both apps read it: published sections in order, each with its published items.
 * Two queries, grouped in memory.
 */
import { asc, eq } from 'drizzle-orm';
import type { Db } from './client.ts';
import { categories, menuItems, type Category, type MenuItem } from './schema.ts';

export interface MenuSectionWithItems extends Category {
	items: MenuItem[];
}

export async function getMenu(db: Db, opts: { includeUnpublished?: boolean } = {}): Promise<MenuSectionWithItems[]> {
	const [cats, items] = await Promise.all([
		db.select().from(categories).orderBy(asc(categories.sortOrder), asc(categories.title)),
		opts.includeUnpublished
			? db.select().from(menuItems).orderBy(asc(menuItems.sortOrder), asc(menuItems.name))
			: db
					.select()
					.from(menuItems)
					.where(eq(menuItems.published, true))
					.orderBy(asc(menuItems.sortOrder), asc(menuItems.name)),
	]);

	const byCategory = new Map<string, MenuItem[]>();
	for (const item of items) {
		const list = byCategory.get(item.categoryId);
		if (list) list.push(item);
		else byCategory.set(item.categoryId, [item]);
	}

	return cats
		.map((cat) => ({ ...cat, items: byCategory.get(cat.id) ?? [] }))
		.filter((section) => opts.includeUnpublished || section.items.length > 0);
}

/**
 * Loads the original website menu (src/static-menu.ts) into the database, and creates
 * the first admin account from ADMIN_EMAIL / ADMIN_PASSWORD. Safe to re-run: the menu is only
 * seeded into an empty database, and an existing admin is left alone.
 *
 *   npm run db:seed              menu + admin
 *   npm run seed -w @serranos/db -- --tables=12   also create tables 1–12
 *
 * With BLOB_READ_WRITE_TOKEN set, the website's bundled food photos are uploaded to Vercel Blob
 * so the ordering app can show them too.
 */
import { readFile } from 'node:fs/promises';
import { count, eq } from 'drizzle-orm';
import { hashPassword } from 'better-auth/crypto';
import { staticMenu as menu } from '../src/static-menu.ts';
import { scriptDb } from './env.ts';
import { account, categories, diningTables, menuItems, user } from '../src/schema.ts';
import { randomToken } from '../src/tokens.ts';

const { db } = scriptDb();

/** Bundled photo keys → files in apps/web/src/assets/photos. */
const photoFiles: Record<string, string> = {
	smashedAvo: 'smashed-avo.jpg',
	biscoffHotcakes: 'biscoff-hotcakes.jpg',
	smoothies: 'smoothies.jpg',
	oatMapleLatte: 'oat-maple-iced-latte.jpg',
	bananaIcedChoc: 'banana-iced-chocolate.jpg',
	coffeeBeans: 'coffee-beans.jpg',
};
const photoFocus: Record<string, string> = {
	smashedAvo: '50% 52%',
	biscoffHotcakes: '50% 62%',
	smoothies: '50% 55%',
	oatMapleLatte: '35% 60%',
	bananaIcedChoc: '50% 50%',
};

async function uploadPhoto(key: string): Promise<{ url: string; pathname: string } | null> {
	if (!process.env.BLOB_READ_WRITE_TOKEN) return null;
	const { put } = await import('@vercel/blob');
	const file = await readFile(new URL(`../../brand/photos/${photoFiles[key]}`, import.meta.url));
	const blob = await put(`menu/${photoFiles[key]}`, file, {
		access: 'public',
		contentType: 'image/jpeg',
		addRandomSuffix: true,
	});
	return { url: blob.url, pathname: blob.pathname };
}

/* ----------------------------------------------------------------- menu */

const [{ n: existing }] = await db.select({ n: count() }).from(categories);
if (existing > 0) {
	console.log(`• menu already has ${existing} sections, leaving it alone`);
} else {
	const uploads = new Map<string, { url: string; pathname: string } | null>();
	let sortCat = 0;
	for (const section of menu) {
		const catId = crypto.randomUUID();
		await db.insert(categories).values({
			id: catId,
			slug: section.id,
			title: section.title,
			kicker: section.kicker,
			filterable: section.filterable !== false,
			sortOrder: (sortCat += 10),
		});
		let sortItem = 0;
		const rows = [];
		for (const item of section.items) {
			let image: { url: string; pathname: string } | null = null;
			if (item.photo) {
				if (!uploads.has(item.photo)) uploads.set(item.photo, await uploadPhoto(item.photo));
				image = uploads.get(item.photo) ?? null;
			}
			rows.push({
				categoryId: catId,
				name: item.name,
				description: item.description ?? null,
				priceCents: Math.round(item.price * 100),
				pricePrefix: item.pricePrefix ?? null,
				tags: item.tags ?? [],
				badge: item.badge ?? null,
				photoKey: item.photo ?? null,
				imageUrl: image?.url ?? null,
				imageKey: image?.pathname ?? null,
				imageFocus: item.photo ? (photoFocus[item.photo] ?? null) : null,
				sortOrder: (sortItem += 10),
			});
		}
		await db.insert(menuItems).values(rows);
	}
	const total = menu.reduce((n, s) => n + s.items.length, 0);
	console.log(`✓ seeded ${menu.length} sections, ${total} items${[...uploads.values()].some(Boolean) ? `, uploaded ${[...uploads.values()].filter(Boolean).length} photos` : ''}`);
}

/* ---------------------------------------------------------------- admin */

const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD;
if (!email || !password) {
	console.log('• ADMIN_EMAIL / ADMIN_PASSWORD not set, skipping the admin account');
} else if (password.length < 12) {
	console.error('✗ ADMIN_PASSWORD must be at least 12 characters');
	process.exitCode = 1;
} else {
	const [found] = await db.select().from(user).where(eq(user.email, email));
	if (found) {
		if (found.role !== 'admin') await db.update(user).set({ role: 'admin' }).where(eq(user.id, found.id));
		console.log(`• ${email} already exists${found.role !== 'admin' ? ', promoted to admin' : ''}`);
	} else {
		const userId = crypto.randomUUID();
		await db.batch([
			db.insert(user).values({ id: userId, name: 'Admin', email, emailVerified: true, role: 'admin' }),
			db.insert(account).values({
				accountId: userId,
				providerId: 'credential',
				userId,
				password: await hashPassword(password),
			}),
		]);
		console.log(`✓ created admin ${email}. Change the password after first sign-in.`);
	}
}

/* --------------------------------------------------------------- tables */

const tablesArg = process.argv.find((a) => a.startsWith('--tables='));
if (tablesArg) {
	const n = Math.min(200, Math.max(0, Number(tablesArg.split('=')[1]) || 0));
	const have = new Set((await db.select({ label: diningTables.label }).from(diningTables)).map((t) => t.label));
	const rows = Array.from({ length: n }, (_, i) => String(i + 1))
		.filter((label) => !have.has(label))
		.map((label) => ({ label, token: randomToken(), sortOrder: Number(label) * 10 }));
	if (rows.length) await db.insert(diningTables).values(rows);
	console.log(`✓ tables: added ${rows.length}`);
}

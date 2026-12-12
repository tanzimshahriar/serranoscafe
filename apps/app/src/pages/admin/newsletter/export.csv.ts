import type { APIRoute } from 'astro';
import { asc } from 'drizzle-orm';
import { subscribers } from '@serranos/db/schema';
import { getDb } from '../../../lib/db';
import { audit } from '../../../lib/audit';

/** CSV of the whole list. Admin-only (middleware). Cells are escaped against spreadsheet formula injection. */
export const GET: APIRoute = async ({ locals }) => {
	const rows = await getDb().select().from(subscribers).orderBy(asc(subscribers.createdAt));
	const cell = (v: unknown) => {
		let s = v instanceof Date ? v.toISOString() : v == null ? '' : String(v);
		if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
		return `"${s.replace(/"/g, '""')}"`;
	};
	const csv = [
		['email', 'name', 'status', 'source', 'joined', 'confirmed', 'unsubscribed'].join(','),
		...rows.map((r) => [r.email, r.name, r.status, r.source, r.createdAt, r.confirmedAt, r.unsubscribedAt].map(cell).join(',')),
	].join('\r\n');
	await audit(locals.user, 'newsletter.export', 'subscriber', null, { rows: rows.length });
	return new Response(csv, {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="serranos-subscribers-${new Date().toISOString().slice(0, 10)}.csv"`,
			'cache-control': 'private, no-store',
		},
	});
};

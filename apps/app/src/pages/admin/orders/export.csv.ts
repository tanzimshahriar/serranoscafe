/**
 * Order history as CSV, for spreadsheets and later analysis. Admin-only (middleware): the file
 * holds customer contact details. Two shapes over the same date range:
 *
 *   kind=orders  one row per order
 *   kind=items   one row per item ordered (name and price as they were at the time)
 *
 * Amounts are dollars with two decimals; times are Melbourne local. Cells are escaped against
 * spreadsheet formula injection. Every export is recorded in the audit log.
 */
import type { APIRoute } from 'astro';
import { optionsLabel } from '@serranos/db/options';
import { and, asc, eq, gte, lte, sql } from 'drizzle-orm';
import { orderItems, orders } from '@serranos/db/schema';
import { getDb } from '../../../lib/db';
import { audit } from '../../../lib/audit';
import { readRange } from '../../../lib/range';
import { TIMEZONE } from '../../../lib/time';

const MAX_ROWS = 100_000;

const stamp = new Intl.DateTimeFormat('en-CA', {
	timeZone: TIMEZONE,
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
});
const local = (d: Date | null) => (d ? stamp.format(d).replace(', ', ' ') : '');
const dollars = (cents: number | null) => (cents == null ? '' : (cents / 100).toFixed(2));
const cell = (v: unknown) => {
	let s = v == null ? '' : String(v);
	if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
	return `"${s.replace(/"/g, '""')}"`;
};
const toCsv = (header: string[], rows: unknown[][]) => [header.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\r\n');

export const GET: APIRoute = async ({ url, locals }) => {
	const range = readRange(url.searchParams, 30, 3660);
	const kind = url.searchParams.get('kind') === 'items' ? 'items' : 'orders';
	const db = getDb();
	const inRange = and(gte(orders.serviceDate, range.from), lte(orders.serviceDate, range.to));
	let csv: string;
	let count: number;

	if (kind === 'orders') {
		const [rows, counts] = await Promise.all([
			db.select().from(orders).where(inRange).orderBy(asc(orders.createdAt)).limit(MAX_ROWS),
			db
				.select({ id: orderItems.orderId, qty: sql<number>`sum(${orderItems.quantity})` })
				.from(orderItems)
				.innerJoin(orders, eq(orderItems.orderId, orders.id))
				.where(inRange)
				.groupBy(orderItems.orderId),
		]);
		const itemCount = new Map(counts.map((c) => [c.id, Number(c.qty)]));
		count = rows.length;
		csv = toCsv(
			['date', 'number', 'placed', 'type', 'table', 'source', 'status', 'payment_status', 'payment_method', 'customer_name', 'customer_phone', 'customer_email', 'items', 'subtotal', 'discount', 'discount_for', 'tip', 'total', 'paid_at', 'completed_at', 'notes', 'order_id'],
			rows.map((o) => [
				o.serviceDate,
				o.number,
				local(o.createdAt),
				o.type === 'dine_in' ? 'dine-in' : 'takeaway',
				o.tableLabel,
				o.source,
				o.status,
				o.paymentStatus,
				o.paymentMethod,
				o.customerName,
				o.customerPhone,
				o.customerEmail,
				itemCount.get(o.id) ?? 0,
				dollars(o.subtotalCents),
				dollars(o.discountCents),
				o.discountLabel,
				dollars(o.tipCents),
				dollars(o.totalCents),
				local(o.paidAt),
				local(o.completedAt),
				o.notes,
				o.id,
			]),
		);
	} else {
		const rows = await db
			.select({
				date: orders.serviceDate,
				number: orders.number,
				placed: orders.createdAt,
				type: orders.type,
				table: orders.tableLabel,
				status: orders.status,
				paymentStatus: orders.paymentStatus,
				orderId: orders.id,
				item: orderItems.name,
				menuItemId: orderItems.menuItemId,
				qty: orderItems.quantity,
				unit: orderItems.unitPriceCents,
				line: orderItems.lineTotalCents,
				note: orderItems.note,
				options: orderItems.options,
			})
			.from(orderItems)
			.innerJoin(orders, eq(orderItems.orderId, orders.id))
			.where(inRange)
			.orderBy(asc(orders.createdAt), asc(orderItems.id))
			.limit(MAX_ROWS);
		count = rows.length;
		csv = toCsv(
			['date', 'order_number', 'placed', 'type', 'table', 'order_status', 'payment_status', 'item', 'options', 'quantity', 'unit_price', 'line_total', 'note', 'menu_item_id', 'order_id'],
			rows.map((r) => [
				r.date,
				r.number,
				local(r.placed),
				r.type === 'dine_in' ? 'dine-in' : 'takeaway',
				r.table,
				r.status,
				r.paymentStatus,
				r.item,
				optionsLabel(r.options),
				r.qty,
				dollars(r.unit),
				dollars(r.line),
				r.note,
				r.menuItemId,
				r.orderId,
			]),
		);
	}

	await audit(locals.user, 'orders.export', 'order', null, { kind, from: range.from, to: range.to, rows: count });
	return new Response(`﻿${csv}`, {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="serranos-${kind}-${range.from}-to-${range.to}.csv"`,
			'cache-control': 'private, no-store',
		},
	});
};

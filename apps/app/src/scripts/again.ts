/**
 * "Order again": adds a past order's items to the cart (on top of anything already in it) and
 * opens the menu. Only item ids and quantities go in: the menu page shows today's prices, drops
 * anything sold out or gone, and the cart's note says which.
 */
import { lineKey } from '@serranos/db/options';
import { AGAIN_KEY, MAX_LINES, MAX_QTY, readCart, writeCart, type Again } from './cart-store';

interface Payload {
	number: number;
	to: string;
	items: { id: string | null; name: string; qty: number; note?: string | null; opts?: string[] }[];
}

document.addEventListener('click', (event) => {
	const button = (event.target as Element).closest<HTMLElement>('[data-again]');
	if (!button) return;
	let data: Payload;
	try {
		data = JSON.parse(button.dataset.again ?? '') as Payload;
	} catch {
		return;
	}

	const lines = readCart();
	for (const item of data.items) {
		if (!item.id) continue;
		// Same options as last time. The menu page checks them against today's menu.
		const opts = Array.isArray(item.opts) ? item.opts.filter((o) => typeof o === 'string').slice(0, 40) : [];
		const line = lines.find((l) => lineKey(l.id, l.opts) === lineKey(item.id!, opts));
		if (line) {
			line.qty = Math.min(MAX_QTY, line.qty + item.qty);
			line.note ||= item.note ?? undefined;
		} else if (lines.length < MAX_LINES) {
			lines.push({ id: item.id, qty: Math.min(MAX_QTY, item.qty), ...(item.note && { note: item.note }), ...(opts.length && { opts }) });
		}
	}
	writeCart(lines);
	const again: Again = { number: data.number, items: data.items.map((i) => ({ id: i.id, name: i.name })) };
	sessionStorage.setItem(AGAIN_KEY, JSON.stringify(again));
	// Only ever a path on this site.
	location.assign(/^\/(?!\/)/.test(data.to) ? data.to : '/');
});

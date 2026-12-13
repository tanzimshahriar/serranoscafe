/** Where the cart lives in the browser. Shared by the cart (cart.ts) and "Order again" (again.ts). */

export interface Line {
	id: string;
	qty: number;
	note?: string;
	/** Option keys (`milk.oat`), as src/lib/orders.ts expects. Absent for items without options. */
	opts?: string[];
}

export const CART_KEY = 'serranos:cart:v1';
/** A cart untouched for this long starts empty again. */
export const CART_MAX_AGE = 12 * 60 * 60 * 1000;
/** Same limits as the server (src/lib/orders.ts). */
export const MAX_QTY = 30;
export const MAX_LINES = 40;
/** Left by "Order again" for the menu page to explain what it added. Read once, then removed. */
export const AGAIN_KEY = 'serranos:again:v1';

export interface Again {
	number: number;
	items: { id: string | null; name: string }[];
}

export function readCart(): Line[] {
	try {
		const saved = JSON.parse(localStorage.getItem(CART_KEY) ?? '') as { lines: Line[]; at: number };
		return Array.isArray(saved.lines) && Date.now() - saved.at < CART_MAX_AGE ? saved.lines : [];
	} catch {
		return [];
	}
}

export const writeCart = (lines: Line[]) => localStorage.setItem(CART_KEY, JSON.stringify({ lines, at: Date.now() }));

/** All money is integer cents (AUD). These are the only places dollars and cents convert. */

export const CURRENCY = 'aud';

/** 2900 → "29", 450 → "4.50". Matches how the website has always printed prices. */
export const formatCents = (cents: number) => (cents % 100 === 0 ? `${cents / 100}` : (cents / 100).toFixed(2));

/** 2900 → "$29.00", for receipts and totals. */
export const formatMoney = (cents: number) =>
	new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100);

/** "29", "29.5", "$29.50" → 2950. Returns null for anything that is not a sane price. */
export function parseDollars(input: string): number | null {
	const clean = input.trim().replace(/^\$/, '');
	if (!/^\d{1,4}(\.\d{1,2})?$/.test(clean)) return null;
	const [whole, frac = ''] = clean.split('.');
	return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

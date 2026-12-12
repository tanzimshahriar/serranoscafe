/**
 * Date ranges for order history, reports and exports. Always whole service days (YYYY-MM-DD in
 * Melbourne), compared as strings against `orders.service_date`, which is indexed.
 */
import { addDays, serviceDate } from './time';

export interface DateRange {
	from: string;
	to: string;
	/** Inclusive length in days. */
	days: number;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const toUtc = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const daysBetween = (from: string, to: string) => Math.round((toUtc(to) - toUtc(from)) / 86_400_000) + 1;

/**
 * Reads `from` / `to` (or the older single `date`) from a query string. Bad or missing values fall
 * back to the last `defaultDays` days; ranges are clamped to `maxDays` and never run past today.
 */
export function readRange(params: URLSearchParams, defaultDays = 1, maxDays = 366): DateRange {
	const today = serviceDate();
	const single = params.get('date');
	let from = params.get('from') ?? single ?? '';
	let to = params.get('to') ?? single ?? '';
	if (!DAY.test(to) || Number.isNaN(toUtc(to)) || to > today) to = today;
	if (!DAY.test(from) || Number.isNaN(toUtc(from))) from = addDays(to, -(defaultDays - 1));
	if (from > to) [from, to] = [to, from];
	if (daysBetween(from, to) > maxDays) from = addDays(to, -(maxDays - 1));
	return { from, to, days: daysBetween(from, to) };
}

/** Quick picks shown above history and reports. */
export function presets(): { label: string; from: string; to: string }[] {
	const today = serviceDate();
	return [
		{ label: 'Today', from: today, to: today },
		{ label: 'Yesterday', from: addDays(today, -1), to: addDays(today, -1) },
		{ label: '7 days', from: addDays(today, -6), to: today },
		{ label: '30 days', from: addDays(today, -29), to: today },
		{ label: 'This month', from: `${today.slice(0, 8)}01`, to: today },
		{ label: '12 months', from: addDays(today, -364), to: today },
	];
}

/** The same-length range just before or after, for the ‹ › buttons. Never runs past today. */
export function shift(range: DateRange, direction: -1 | 1): DateRange | null {
	const from = addDays(range.from, direction * range.days);
	const to = addDays(range.to, direction * range.days);
	if (direction === 1 && from > serviceDate()) return null;
	return readRange(new URLSearchParams({ from, to }), range.days);
}

const dayName = (d: string, opts: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-AU', { ...opts, timeZone: 'UTC' });

/** "Friday 12 December 2026" or "1 – 12 December 2026". */
export function rangeLabel({ from, to }: DateRange): string {
	if (from === to) return dayName(from, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
	const sameYear = from.slice(0, 4) === to.slice(0, 4);
	return `${dayName(from, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })} – ${dayName(to, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

/** Short day for table rows: "Fri 12 Dec". */
export const dayShort = (d: string) => dayName(d, { weekday: 'short', day: 'numeric', month: 'short' });

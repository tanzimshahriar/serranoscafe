/**
 * Opening hours: when customers may order. Worked out on the server in Melbourne time. The menu
 * page shows the result and checkout enforces it, so a stale page can't sneak an order in.
 */
import type { HoursSettings } from './settings';
import { addDays, serviceDate, shortDay, startOfServiceDate, TIMEZONE } from './time';

/** Monday first, like `HoursSettings.week`. */
export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const toMinutes = (hhmm: string) => {
	const [h, m] = hhmm.split(':').map(Number);
	return h * 60 + m;
};

/** 450 → "7:30 am", 420 → "7 am". */
export function minutesLabel(total: number) {
	const h = Math.floor(total / 60) % 24;
	const m = total % 60;
	return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
}

const partsFmt = new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
const WEEKDAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function cafeNow(now: Date) {
	const parts = partsFmt.formatToParts(now);
	const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
	return { date: serviceDate(now), dow: WEEKDAY.indexOf(get('weekday')), minutes: (Number(get('hour')) % 24) * 60 + Number(get('minute')) };
}

export interface OrderWindow {
	open: boolean;
	/** While open: when today's last orders are, e.g. "3:45 pm". */
	lastOrder?: string;
	/** While open: minutes until last orders. */
	minutesLeft?: number;
	/** While closed: when ordering opens next, e.g. "tomorrow at 7 am". */
	reopens?: string;
}

/** Whether customers can order right now, by the opening hours alone. */
export function orderWindow(hours: HoursSettings, now = new Date()): OrderWindow {
	if (!hours.enabled) return { open: true };
	const { date, dow, minutes } = cafeNow(now);

	/** The ordering window on the day `offset` days from today, or null if closed that day. */
	const day = (offset: number) => {
		const d = hours.week[(dow + offset) % 7];
		const on = addDays(date, offset);
		if (!d || d.closed || hours.closedDates.includes(on) || !TIME_RE.test(d.open) || !TIME_RE.test(d.close)) return null;
		const open = toMinutes(d.open);
		const last = toMinutes(d.close) - hours.lastOrderMinutes;
		return last > open ? { open, last, on } : null;
	};

	const today = day(0);
	if (today && minutes >= today.open && minutes < today.last) {
		return { open: true, lastOrder: minutesLabel(today.last), minutesLeft: today.last - minutes };
	}
	if (today && minutes < today.open) return { open: false, reopens: `today at ${minutesLabel(today.open)}` };
	for (let i = 1; i <= 21; i++) {
		const next = day(i);
		if (!next) continue;
		const when = i === 1 ? 'tomorrow' : i < 7 ? DAY_NAMES[(dow + i) % 7] : `on ${shortDay(startOfServiceDate(next.on)).replace(',', '')}`;
		return { open: false, reopens: `${when} at ${minutesLabel(next.open)}` };
	}
	return { open: false };
}

export const closedMessage = (w: OrderWindow) =>
	`We’re closed for orders right now.${w.reopens ? ` Orders open again ${w.reopens}.` : ''}`;

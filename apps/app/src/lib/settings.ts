import { eq, inArray } from 'drizzle-orm';
import { settings } from '@serranos/db/schema';
import { getDb } from './db';

export interface OrderingSettings {
	/** Master switch. Off = the app shows the menu but nobody can order. */
	enabled: boolean;
	pickupEnabled: boolean;
	tableEnabled: boolean;
	/** Quoted pickup time, in minutes. */
	pickupMinutes: number;
	/** Shown on the order page when ordering is off, e.g. "Back at 7am". */
	pausedMessage: string;
	/** Offer a tip when the customer pays by card. "No tip" is always the default. */
	tipsEnabled: boolean;
	/** The tip choices, in percent of the amount being paid. */
	tipPercents: number[];
	/** Busy mode: extra minutes on every quoted pickup time, until `busyUntil` (ms epoch). */
	busyMinutes: number;
	busyUntil: number;
}

/** Busy mode switches itself off after this long, so nobody has to remember to. */
export const BUSY_FOR_MS = 90 * 60 * 1000;

/** Extra minutes from busy mode right now (0 when it's off or has run out). */
export const busyExtra = (o: Pick<OrderingSettings, 'busyMinutes' | 'busyUntil'>, now = Date.now()) => (o.busyUntil > now ? o.busyMinutes : 0);

/** The pickup time to quote customers, busy mode included. */
export const pickupEstimate = (o: Pick<OrderingSettings, 'pickupMinutes' | 'busyMinutes' | 'busyUntil'>, now = Date.now()) => o.pickupMinutes + busyExtra(o, now);

export interface DayHours {
	closed: boolean;
	/** "HH:MM", 24-hour, Melbourne time. */
	open: string;
	close: string;
}

export interface HoursSettings {
	/** On: customers can only order during opening hours. Off: whenever "Taking orders" is on. */
	enabled: boolean;
	/** Monday first. */
	week: DayHours[];
	/** Stop taking orders this many minutes before closing, so the kitchen can finish. */
	lastOrderMinutes: number;
	/** YYYY-MM-DD days the cafe is shut, such as public holidays. */
	closedDates: string[];
}

export interface WebsiteSettings {
	lastDeployAt?: number;
	lastDeployBy?: string;
	lastDeployReason?: string;
	lastDeployOk?: boolean;
	lastDeployError?: string;
}

export interface LoyaltySettings {
	/** Off = no points are earned or spent, and rewards are hidden. Points already earned are kept. */
	enabled: boolean;
	/** Points per whole dollar paid (after discounts). */
	pointsPerDollar: number;
	/** Points a new customer account starts with. */
	signupBonus: number;
}

interface SettingsMap {
	ordering: OrderingSettings;
	website: WebsiteSettings;
	loyalty: LoyaltySettings;
	hours: HoursSettings;
}

const defaults: SettingsMap = {
	ordering: { enabled: true, pickupEnabled: true, tableEnabled: true, pickupMinutes: 20, pausedMessage: '', tipsEnabled: true, tipPercents: [5, 10, 15], busyMinutes: 0, busyUntil: 0 },
	website: {},
	loyalty: { enabled: false, pointsPerDollar: 1, signupBonus: 0 },
	// The same hours as the website (apps/web/src/data/site.ts).
	hours: {
		enabled: true,
		week: [
			...Array.from({ length: 5 }, () => ({ closed: false, open: '07:00', close: '16:00' })),
			{ closed: false, open: '07:30', close: '15:00' },
			{ closed: false, open: '08:00', close: '15:00' },
		],
		lastOrderMinutes: 15,
		closedDates: [],
	},
};

export async function getSetting<K extends keyof SettingsMap>(key: K): Promise<SettingsMap[K]> {
	const [row] = await getDb().select().from(settings).where(eq(settings.key, key));
	return { ...defaults[key], ...((row?.value as object) ?? {}) } as SettingsMap[K];
}

export async function getSettings<K extends keyof SettingsMap>(keys: K[]): Promise<Pick<SettingsMap, K>> {
	const rows = await getDb().select().from(settings).where(inArray(settings.key, keys));
	const out = {} as Pick<SettingsMap, K>;
	for (const key of keys) {
		const row = rows.find((r) => r.key === key);
		out[key] = { ...defaults[key], ...((row?.value as object) ?? {}) } as SettingsMap[K];
	}
	return out;
}

export async function setSetting<K extends keyof SettingsMap>(key: K, value: Partial<SettingsMap[K]>) {
	const next = { ...(await getSetting(key)), ...value };
	await getDb()
		.insert(settings)
		.values({ key, value: next })
		.onConflictDoUpdate({ target: settings.key, set: { value: next, updatedAt: new Date() } });
	return next;
}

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
}

const defaults: SettingsMap = {
	ordering: { enabled: true, pickupEnabled: true, tableEnabled: true, pickupMinutes: 20, pausedMessage: '' },
	website: {},
	loyalty: { enabled: false, pointsPerDollar: 1, signupBonus: 0 },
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

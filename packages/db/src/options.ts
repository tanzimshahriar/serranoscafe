/**
 * Item options ("modifiers"): milk, size, extra shot, add-ons. Stored as JSON on the menu item
 * and snapshotted onto each order line. Pure functions with no imports beyond money, so the
 * server (pricing, validation) and the browser (the options sheet, the cart) share one set of rules.
 *
 * Two kinds of group:
 * - `one`: exactly one choice. The first choice that isn't sold out is the default, so a group
 *   never has to be "required": the customer, staff or a reorder always gets a sensible pick.
 * - `any`: none, or up to `max` choices (add-ons).
 *
 * A selection is a list of keys, `group.choice` (e.g. `milk.oat`).
 */
import { formatCents, parseDollars } from './money.ts';

export interface OptionChoice {
	id: string;
	name: string;
	/** Added to the item's price. 0 for no charge. */
	priceCents: number;
	soldOut?: boolean;
}

export interface OptionGroup {
	id: string;
	name: string;
	pick: 'one' | 'any';
	/** `any` groups only: most choices allowed. Absent = all of them. */
	max?: number;
	choices: OptionChoice[];
}

/** What an order line keeps: enough to show, reprice-proof, and reorder. */
export interface ChosenOption {
	key: string;
	group: string;
	name: string;
	priceCents: number;
}

export const MAX_GROUPS = 8;
export const MAX_CHOICES = 20;
const MAX_CHOICE_CENTS = 10_000;

const slug = (s: string) =>
	s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '')
		.slice(0, 30) || 'x';

const unique = (base: string, taken: Set<string>) => {
	let id = base;
	for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
	taken.add(id);
	return id;
};

/* ------------------------------------------------------------ admin text */

/**
 * The admin writes options as plain lines, one group per line:
 *
 *     Milk: Full cream, Skim, Oat +0.80, Almond +0.80
 *     Size: Regular, Large +1
 *     Extras (any): Extra shot +0.50, Vanilla syrup +0.60 (sold out)
 *     Sauces (up to 2): BBQ, Aioli, Chilli mayo +0.50
 *
 * Returns the groups, or the first problem in words the admin can act on.
 */
export function parseOptionsText(text: string): { ok: true; groups: OptionGroup[] } | { ok: false; error: string } {
	const lines = text
		.replace(/\r\n/g, '\n')
		.split('\n')
		.map((l) => l.trim())
		.filter(Boolean);
	if (lines.length > MAX_GROUPS) return { ok: false, error: `Up to ${MAX_GROUPS} option groups per item.` };

	const groupIds = new Set<string>();
	const groups: OptionGroup[] = [];
	for (const [n, line] of lines.entries()) {
		const at = `Line ${n + 1}`;
		const m = line.match(/^([^:()]{1,40}?)\s*(?:\(\s*(any|up to\s+(\d{1,2}))\s*\))?\s*:\s*(.+)$/i);
		if (!m) return { ok: false, error: `${at}: write it like “Milk: Full cream, Oat +0.80”.` };
		const [, rawName, kind, upTo, rawChoices] = m;
		const name = rawName.trim();
		const pick: OptionGroup['pick'] = kind ? 'any' : 'one';

		const choiceIds = new Set<string>();
		const choices: OptionChoice[] = [];
		for (const raw of rawChoices.split(',')) {
			let part = raw.trim();
			if (!part) continue;
			const soldOut = /\(\s*sold out\s*\)/i.test(part);
			part = part.replace(/\(\s*sold out\s*\)/gi, '').trim();
			const priced = part.match(/^(.*?)\s*\+\s*(\S+)$/);
			const choiceName = (priced ? priced[1] : part).trim();
			// Anything after a "+" must be a price: "Large +abc" is a typo, not a free choice.
			const priceCents = priced ? parseDollars(priced[2]) : 0;
			if (!choiceName || choiceName.length > 40) return { ok: false, error: `${at}: each choice needs a name of up to 40 characters.` };
			if (priceCents === null || priceCents > MAX_CHOICE_CENTS) return { ok: false, error: `${at}: “${part}” has a price we can’t read. Write it like +0.80.` };
			choices.push({ id: unique(slug(choiceName), choiceIds), name: choiceName, priceCents, ...(soldOut && { soldOut }) });
		}
		if (!choices.length) return { ok: false, error: `${at}: add at least one choice after the colon.` };
		if (choices.length > MAX_CHOICES) return { ok: false, error: `${at}: up to ${MAX_CHOICES} choices per group.` };
		if (pick === 'one' && choices.length < 2) return { ok: false, error: `${at}: “${name}” needs two or more choices, or add “(any)” to make it an add-on.` };
		const max = upTo ? Number(upTo) : undefined;
		if (max !== undefined && (max < 1 || max > choices.length)) return { ok: false, error: `${at}: “up to ${max}” must be between 1 and ${choices.length}.` };

		groups.push({ id: unique(slug(name), groupIds), name, pick, ...(max !== undefined && max < choices.length && { max }), choices });
	}
	return { ok: true, groups };
}

/** Back to the admin's text, for editing. Round-trips with `parseOptionsText`. */
export function formatOptionsText(groups: OptionGroup[] | null | undefined): string {
	return (groups ?? [])
		.map((g) => {
			const kind = g.pick === 'any' ? (g.max ? ` (up to ${g.max})` : ' (any)') : '';
			const choices = g.choices.map((c) => `${c.name}${c.priceCents ? ` +${formatCents(c.priceCents)}` : ''}${c.soldOut ? ' (sold out)' : ''}`);
			return `${g.name}${kind}: ${choices.join(', ')}`;
		})
		.join('\n');
}

/* ------------------------------------------------------------- choosing */

export type Resolved = { ok: true; chosen: ChosenOption[]; extraCents: number; keys: string[] } | { ok: false; error: string };

/**
 * Turns the keys a customer picked into the options they get, with the price on top. Fills in
 * defaults for `one` groups. Refuses unknown keys, sold-out choices and too many add-ons, so a
 * tampered or stale cart can never buy something that isn't on offer.
 */
export function resolveOptions(itemName: string, groups: OptionGroup[] | null | undefined, picked: readonly string[] = []): Resolved {
	const list = groups ?? [];
	const wanted = new Set(picked);
	const known = new Set(list.flatMap((g) => g.choices.map((c) => `${g.id}.${c.id}`)));
	for (const key of wanted) if (!known.has(key)) return { ok: false, error: `The choices for ${itemName} have changed. Please pick them again.` };

	const chosen: ChosenOption[] = [];
	for (const g of list) {
		const hits = g.choices.filter((c) => wanted.has(`${g.id}.${c.id}`));
		if (g.pick === 'one') {
			if (hits.length > 1) return { ok: false, error: `Pick one ${g.name.toLowerCase()} for ${itemName}.` };
			const pick = hits[0] ?? g.choices.find((c) => !c.soldOut);
			if (!pick) return { ok: false, error: `${itemName} is sold out right now.` };
			if (pick.soldOut) return { ok: false, error: `${pick.name} is sold out right now. Please pick another ${g.name.toLowerCase()}.` };
			chosen.push({ key: `${g.id}.${pick.id}`, group: g.name, name: pick.name, priceCents: pick.priceCents });
		} else {
			if (g.max && hits.length > g.max) return { ok: false, error: `Up to ${g.max} ${g.name.toLowerCase()} for ${itemName}.` };
			const gone = hits.find((c) => c.soldOut);
			if (gone) return { ok: false, error: `${gone.name} is sold out right now.` };
			for (const c of hits) chosen.push({ key: `${g.id}.${c.id}`, group: g.name, name: c.name, priceCents: c.priceCents });
		}
	}
	const keys = chosen.map((c) => c.key);
	return { ok: true, chosen, extraCents: chosen.reduce((n, c) => n + c.priceCents, 0), keys };
}

/** "Oat · Large · Extra shot", for tickets, receipts and Stripe. */
export const optionsLabel = (chosen: readonly Pick<ChosenOption, 'name'>[] | null | undefined) => (chosen ?? []).map((c) => c.name).join(' · ');

/** The same item with the same choices is one cart line. */
export const lineKey = (id: string, keys: readonly string[] = []) => (keys.length ? `${id}|${[...keys].sort().join(',')}` : id);

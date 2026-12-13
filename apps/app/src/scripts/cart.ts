/**
 * The customer cart. Lives in localStorage; the server sees it once, at checkout, as a list of
 * item ids and quantities (prices are always worked out on the server).
 */
import { AGAIN_KEY, MAX_LINES, MAX_QTY, readCart, writeCart, type Again, type Line } from './cart-store';
import { lineKey, optionsLabel, resolveOptions, type OptionGroup } from '@serranos/db/options';

const root = document.querySelector<HTMLElement>('[data-order-menu]');

if (root) {
	const ME_KEY = 'serranos:me:v1';
	const ORDERS_KEY = 'serranos:orders:v1';
	const open = root.dataset.open === 'true';

	const money = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' });
	const fmt = (cents: number) => money.format(cents / 100);

	/* ----------------------------------------------------------- menu data */

	interface Dish {
		name: string;
		price: number;
		available: boolean;
		el: HTMLElement;
		options: OptionGroup[];
		desc: string;
	}
	const dishes = new Map<string, Dish>();
	for (const el of root.querySelectorAll<HTMLElement>('[data-dish]')) {
		let options: OptionGroup[] = [];
		try {
			options = el.dataset.options ? (JSON.parse(el.dataset.options) as OptionGroup[]) : [];
		} catch {
			// Bad data: offer the plain item; checkout would refuse anything odd anyway.
		}
		dishes.set(el.dataset.dish!, {
			name: el.dataset.name!,
			price: Number(el.dataset.price),
			available: el.dataset.available === 'true',
			el,
			options,
			desc: el.dataset.desc ?? '',
		});
	}
	const hasOptions = (id: string) => (dishes.get(id)?.options.length ?? 0) > 0;

	const form = root.querySelector<HTMLFormElement>('[data-checkout]');

	/* --------------------------------------------------------------- state */

	const read = <T,>(key: string, fallback: T): T => {
		try {
			return JSON.parse(localStorage.getItem(key) ?? '') as T;
		} catch {
			return fallback;
		}
	};

	const save = () => writeCart(lines);

	/** A line's options checked against today's menu: defaults filled in, or null if it can't be had. */
	function checkLine(l: Line): Line | null {
		const dish = dishes.get(l.id);
		if (!dish?.available) return null;
		const r = resolveOptions(dish.name, dish.options, l.opts ?? []);
		if (!r.ok) return null;
		return { id: l.id, qty: l.qty, ...(l.note && { note: l.note }), ...(r.keys.length && { opts: r.keys }) };
	}

	const keyOf = (l: Line) => lineKey(l.id, l.opts);

	/** Same item, same options: one line. */
	function merge(list: Line[]): Line[] {
		const out: Line[] = [];
		for (const l of list) {
			const same = out.find((o) => keyOf(o) === keyOf(l));
			if (same) {
				same.qty = Math.min(MAX_QTY, same.qty + l.qty);
				same.note ||= l.note;
			} else if (out.length < MAX_LINES) out.push({ ...l });
		}
		return out;
	}

	// Drop anything no longer on the menu, sold out, or whose options have changed since it was
	// added, for good: it shouldn't slip back in later without the customer seeing it go.
	const stored = readCart();
	let lines: Line[] = merge(stored.map(checkLine).filter((l): l is Line => l !== null));
	if (JSON.stringify(lines) !== JSON.stringify(stored)) save();
	/** On the menu: every line of this dish, whatever its options. */
	const qtyOf = (id: string) => lines.reduce((n, l) => n + (l.id === id ? l.qty : 0), 0);
	const qtyOfKey = (key: string) => lines.find((l) => keyOf(l) === key)?.qty ?? 0;
	const count = () => lines.reduce((n, l) => n + l.qty, 0);
	/** Base price plus options, as checkout will work it out. */
	function unitPrice(l: Line) {
		const dish = dishes.get(l.id);
		if (!dish) return 0;
		const r = resolveOptions(dish.name, dish.options, l.opts ?? []);
		return dish.price + (r.ok ? r.extraCents : 0);
	}
	const total = () => lines.reduce((n, l) => n + unitPrice(l) * l.qty, 0);

	/** Sets the quantity of one cart line (by its key); 0 removes it. A new key is a plain item. */
	function setQty(key: string, qty: number) {
		const q = Math.max(0, Math.min(MAX_QTY, qty));
		const line = lines.find((l) => keyOf(l) === key);
		if (q === 0) lines = lines.filter((l) => keyOf(l) !== key);
		else if (line) line.qty = q;
		else if (lines.length < MAX_LINES) lines.push({ id: key, qty: q });
		changed();
	}

	/** Adds a dish with these options (merging into a matching line). */
	function addLine(id: string, opts: string[], qty: number) {
		lines = merge([...lines, { id, qty, ...(opts.length && { opts }) }]);
		changed();
	}

	function changed() {
		save();
		render();
		requote();
	}

	/* -------------------------------------------------- rewards & codes */

	// The menu page is cached for everyone, so anything personal (points, rewards) is fetched here.
	// Discounts shown in the cart are a preview from /api/quote; checkout works them out again.
	interface Rewards {
		enabled: boolean;
		member?: boolean;
		points?: number;
		pointsPerDollar?: number;
		signupBonus?: number;
		rewards?: { id: string; name: string; pointsCost: number; affordable: boolean }[];
	}
	let rewards: Rewards | null = null;
	let discount: { cents: number; label: string } | null = null;
	/** What the food comes to after any discount. Points and tips are worked out on this. */
	const payable = () => Math.max(0, total() - (discount?.cents ?? 0));

	const rewardBox = root.querySelector<HTMLElement>('[data-rewards]');
	const rewardSelect = root.querySelector<HTMLSelectElement>('[data-reward]');
	const pointsLabel = root.querySelector<HTMLElement>('[data-points]');
	const codeInput = root.querySelector<HTMLInputElement>('[data-code]');
	const dealMsg = root.querySelector<HTMLElement>('[data-deal-msg]');
	const join = root.querySelector<HTMLElement>('[data-join]');
	const discountRow = root.querySelector<HTMLElement>('[data-discount-row]');
	const applyButton = root.querySelector<HTMLButtonElement>('[data-code-apply]');

	function say(text: string, kind: 'ok' | 'error' | '' = '') {
		if (!dealMsg) return;
		dealMsg.textContent = text;
		dealMsg.dataset.kind = kind;
		dealMsg.hidden = !text;
	}

	function renderRewardsHint() {
		if (!rewards?.enabled || !join) return;
		const earn = Math.floor((payable() * (rewards.pointsPerDollar ?? 1)) / 100);
		if (rewards.member) {
			join.textContent = earn > 0 ? `You’ll earn ${earn} points on this order.` : '';
			join.hidden = earn <= 0;
			return;
		}
		const next = encodeURIComponent(location.pathname + location.search);
		join.replaceChildren(
			Object.assign(document.createElement('a'), { className: 'link', href: `/login?next=${next}`, textContent: 'Sign in' }),
			' or ',
			Object.assign(document.createElement('a'), { className: 'link', href: `/signup?next=${next}`, textContent: 'create an account' }),
			` to earn ${earn > 0 ? `${earn} points on this order` : 'points'} towards free food${rewards.signupBonus ? `, plus ${rewards.signupBonus} welcome points` : ''}.`,
		);
		join.hidden = false;
	}

	let rewardsLoaded = false;
	async function loadRewards() {
		if (rewardsLoaded) return;
		rewardsLoaded = true;
		try {
			const res = await fetch('/api/me/rewards', { headers: { accept: 'application/json' } });
			rewards = (await res.json()) as Rewards;
		} catch {
			return;
		}
		if (!rewards.enabled) return;
		if (rewards.member && rewardBox && rewardSelect && rewards.rewards?.length) {
			for (const r of rewards.rewards) {
				const need = r.pointsCost - (rewards.points ?? 0);
				const option = new Option(r.affordable ? `${r.name} · ${r.pointsCost} points` : `${r.name} · ${need} more points to go`, r.id);
				option.disabled = !r.affordable;
				rewardSelect.add(option);
			}
			if (pointsLabel) pointsLabel.textContent = `(you have ${rewards.points ?? 0} points)`;
			rewardBox.hidden = false;
		}
		renderRewardsHint();
	}

	let quoteTimer = 0;
	let quoteSeq = 0;
	async function quote(): Promise<void> {
		const code = codeInput?.value.trim() ?? '';
		const reward = rewardSelect?.value ?? '';
		const seq = ++quoteSeq;
		if ((!code && !reward) || !lines.length) {
			discount = null;
			if (!code && !reward) say('');
			renderTotals();
			return;
		}
		const body = new FormData();
		if (code) body.set('code', code);
		if (reward) body.set('reward', reward);
		body.set('cart', JSON.stringify(lines));
		try {
			const res = await fetch('/api/quote', { method: 'POST', body, headers: { accept: 'application/json' } });
			const data = (await res.json().catch(() => ({}))) as { discountCents?: number; label?: string; error?: string };
			if (seq !== quoteSeq) return; // a newer check is on its way
			if (res.ok && data.discountCents) {
				discount = { cents: data.discountCents, label: data.label ?? 'Discount' };
				say(`${discount.label} applied.`, 'ok');
			} else {
				discount = null;
				// A reward that can't be used is unpicked, so the order doesn't go in asking for it.
				if (reward && rewardSelect) rewardSelect.value = '';
				say(data.error ?? 'That didn’t work. Please try again.', 'error');
			}
		} catch {
			discount = null;
			say('No connection. Check your internet and try again.', 'error');
		}
		renderTotals();
	}
	/** The cart changed: a percent-off or a free item may be worth something else now. */
	function requote() {
		if (!discount && !codeInput?.value.trim() && !rewardSelect?.value) return;
		clearTimeout(quoteTimer);
		quoteTimer = window.setTimeout(quote, 350);
	}

	/* ---------------------------------------------------------------- tips */

	// Only when paying by card, and never preselected. Checkout works the tip out again itself.
	const tipBox = root.querySelector<HTMLFieldSetElement>('[data-tips]');
	const tipRow = root.querySelector<HTMLElement>('[data-tip-row]');
	const tipFor = (cents: number, percent: number) => Math.round((cents * percent) / 100);
	const paymentChoice = () => (form?.elements.namedItem('payment') as RadioNodeList | HTMLInputElement | null)?.value;
	const tipCents = () => {
		if (!tipBox || tipBox.hidden) return 0;
		return tipFor(payable(), Number((form?.elements.namedItem('tip') as RadioNodeList | null)?.value) || 0);
	};
	/** What the customer pays: food after discounts, plus any tip. */
	const due = () => payable() + tipCents();

	function renderTip() {
		if (!tipBox) return;
		const show = paymentChoice() === 'stripe' && payable() > 0;
		tipBox.hidden = !show;
		// A hidden choice isn't sent.
		tipBox.disabled = !show;
		for (const el of tipBox.querySelectorAll<HTMLElement>('[data-tip-amount]')) {
			const percent = Number(el.closest('label')?.querySelector<HTMLInputElement>('[data-tip-percent]')?.value);
			el.textContent = fmt(tipFor(payable(), percent));
		}
		if (tipRow) {
			const tip = tipCents();
			tipRow.hidden = tip === 0;
			tipRow.querySelector('[data-tip-row-amount]')!.textContent = fmt(tip);
		}
	}

	/* -------------------------------------------------------------- render */

	const bar = root.querySelector<HTMLButtonElement>('[data-cart-open]');
	const barCount = root.querySelector<HTMLElement>('[data-cart-count]');
	const barTotal = root.querySelector<HTMLElement>('[data-cart-total]');
	const dialog = root.querySelector<HTMLDialogElement>('[data-cart]');
	const list = root.querySelector<HTMLUListElement>('[data-cart-lines]');
	const empty = root.querySelector<HTMLElement>('[data-cart-empty]');
	const sum = root.querySelector<HTMLElement>('[data-cart-sum]');
	const submitLabel = root.querySelector<HTMLElement>('[data-submit-label]');
	const submit = root.querySelector<HTMLButtonElement>('[data-cart-submit]');
	const errorBox = root.querySelector<HTMLElement>('[data-cart-error]');

	function renderSteppers() {
		for (const [id, dish] of dishes) {
			const stepper = dish.el.querySelector<HTMLElement>('[data-stepper]');
			if (!stepper) continue;
			const q = qtyOf(id);
			stepper.dataset.active = String(q > 0);
			// With options, "one less" is ambiguous (which one?), so that's done in the cart.
			stepper.querySelector<HTMLElement>('[data-dec]')!.hidden = q === 0 || dish.options.length > 0;
			const qty = stepper.querySelector<HTMLElement>('[data-qty]')!;
			qty.hidden = q === 0;
			qty.textContent = String(q);
		}
	}

	function lineEl(line: Line) {
		const dish = dishes.get(line.id)!;
		const li = document.createElement('li');
		li.dataset.line = keyOf(line);
		const name = Object.assign(document.createElement('span'), { className: 'line__name', textContent: dish.name });
		const price = Object.assign(document.createElement('span'), { className: 'line__price', textContent: fmt(unitPrice(line) * line.qty) });
		const r = line.opts?.length ? resolveOptions(dish.name, dish.options, line.opts) : null;
		const opts = r?.ok ? Object.assign(document.createElement('span'), { className: 'line__opts', textContent: optionsLabel(r.chosen) }) : null;
		const ctl = Object.assign(document.createElement('div'), { className: 'line__ctl' });
		ctl.innerHTML =
			'<div class="stepper"><button type="button" class="stepper__btn" data-line-dec aria-label="One less"><svg class="btn__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg></button>' +
			'<span class="num stepper__qty"></span>' +
			'<button type="button" class="stepper__btn" data-line-inc aria-label="One more"><svg class="btn__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button></div>';
		ctl.querySelector('.stepper__qty')!.textContent = String(line.qty);
		const note = Object.assign(document.createElement('input'), {
			className: 'line__note',
			placeholder: 'Note for the kitchen',
			maxLength: 140,
			value: line.note ?? '',
		});
		note.setAttribute('aria-label', `Note for ${dish.name}`);
		note.dataset.lineNote = '';
		ctl.append(note);
		li.append(name, price, ...(opts ? [opts] : []), ctl);
		return li;
	}

	function renderCart() {
		if (!list) return;
		list.replaceChildren(...lines.map(lineEl));
		if (empty) empty.hidden = lines.length > 0;
		renderSuggestions();
		renderTotals();
	}

	/** "Add something?": flagged items not already in the order, up to three. */
	const suggestBox = root.querySelector<HTMLElement>('[data-suggest]');
	function renderSuggestions() {
		if (!suggestBox) return;
		let shown = 0;
		for (const li of suggestBox.querySelectorAll<HTMLElement>('[data-suggest-item]')) {
			const id = li.dataset.suggestItem!;
			const show = shown < 3 && lines.length > 0 && qtyOf(id) === 0 && Boolean(dishes.get(id)?.available);
			li.hidden = !show;
			if (show) shown++;
		}
		suggestBox.hidden = shown === 0;
	}

	function renderTotals() {
		renderTip();
		if (sum) sum.textContent = fmt(due());
		if (discountRow) {
			discountRow.hidden = !discount;
			if (discount) {
				discountRow.querySelector('[data-discount-label]')!.textContent = discount.label;
				discountRow.querySelector('[data-discount-amount]')!.textContent = `−${fmt(Math.min(discount.cents, total()))}`;
			}
		}
		renderRewardsHint();
		updateSubmit();
	}

	function updateSubmit() {
		if (!submitLabel || !form) return;
		submitLabel.textContent = paymentChoice() === 'stripe' && due() > 0 ? `Pay ${fmt(due())}` : 'Send to the kitchen';
		if (submit) submit.disabled = lines.length === 0;
	}

	let lastCount = count();
	function render() {
		renderSteppers();
		if (bar && barCount && barTotal) {
			const n = count();
			bar.hidden = n === 0 || !open;
			barCount.textContent = String(n);
			barTotal.textContent = fmt(total());
			if (n > lastCount) {
				barCount.classList.remove('is-bump');
				void barCount.offsetWidth;
				barCount.classList.add('is-bump');
			}
			lastCount = n;
		}
		if (dialog?.open) renderCart();
	}

	/* ------------------------------------------------------- options sheet */

	// Dishes with options (milk, size, extras) open this sheet instead of going straight in.
	const sheet = root.querySelector<HTMLDialogElement>('[data-sheet]');
	const sheetGroups = sheet?.querySelector<HTMLElement>('[data-sheet-groups]');
	let sheetDish: string | null = null;
	let sheetQty = 1;
	let sheetReturn: HTMLElement | null = null;

	const sheetKeys = () => [...(sheetGroups?.querySelectorAll<HTMLInputElement>('input:checked') ?? [])].map((i) => i.value);

	function openSheet(id: string, from: HTMLElement | null) {
		const dish = dishes.get(id);
		if (!dish?.available || !sheet || !sheetGroups || !open) return;
		sheetDish = id;
		sheetQty = 1;
		sheetReturn = from;
		sheet.querySelector('[data-sheet-title]')!.textContent = dish.name;
		const desc = sheet.querySelector<HTMLElement>('[data-sheet-desc]')!;
		desc.textContent = dish.desc;
		desc.hidden = !dish.desc;

		sheetGroups.replaceChildren(
			...dish.options.map((g) => {
				const set = document.createElement('fieldset');
				if (g.pick === 'any' && g.max) set.dataset.max = String(g.max);
				const legend = document.createElement('legend');
				const hint = g.pick === 'one' ? 'Pick one' : g.max ? `Up to ${g.max}` : 'Optional';
				legend.append(Object.assign(document.createElement('span'), { textContent: g.name }), Object.assign(document.createElement('small'), { textContent: hint }));
				set.append(legend);
				const firstOpen = g.choices.find((c) => !c.soldOut);
				for (const c of g.choices) {
					const label = document.createElement('label');
					label.className = 'opt';
					const input = Object.assign(document.createElement('input'), {
						type: g.pick === 'one' ? 'radio' : 'checkbox',
						name: `opt-${g.id}`,
						value: `${g.id}.${c.id}`,
						disabled: Boolean(c.soldOut),
						checked: g.pick === 'one' && c === firstOpen,
					});
					if (c.soldOut) input.dataset.soldOut = '';
					label.append(
						input,
						Object.assign(document.createElement('span'), { textContent: c.soldOut ? `${c.name} · sold out` : c.name }),
						Object.assign(document.createElement('span'), { className: 'opt__price', textContent: c.priceCents ? `+${fmt(c.priceCents)}` : '' }),
					);
					set.append(label);
				}
				return set;
			}),
		);
		updateSheet();
		sheet.showModal();
		sheetGroups.scrollTop = 0;
	}

	function updateSheet() {
		const dish = sheetDish ? dishes.get(sheetDish) : undefined;
		if (!dish || !sheet || !sheetGroups) return;
		// "Up to 2": once two are ticked, the rest wait until one is unticked.
		for (const set of sheetGroups.querySelectorAll<HTMLFieldSetElement>('fieldset[data-max]')) {
			const boxes = [...set.querySelectorAll<HTMLInputElement>('input')];
			const full = boxes.filter((b) => b.checked).length >= Number(set.dataset.max);
			for (const b of boxes) if (!('soldOut' in b.dataset)) b.disabled = full && !b.checked;
		}
		const r = resolveOptions(dish.name, dish.options, sheetKeys());
		const each = dish.price + (r.ok ? r.extraCents : 0);
		sheet.querySelector('[data-sheet-qty]')!.textContent = String(sheetQty);
		sheet.querySelector('[data-sheet-add-label]')!.textContent = `Add ${sheetQty} · ${fmt(each * sheetQty)}`;
		sheet.querySelector<HTMLButtonElement>('[data-sheet-dec]')!.disabled = sheetQty <= 1;
		sheet.querySelector<HTMLButtonElement>('[data-sheet-inc]')!.disabled = sheetQty >= MAX_QTY;
		sheet.querySelector<HTMLButtonElement>('[data-sheet-add]')!.disabled = !r.ok;
	}

	sheet?.addEventListener('change', updateSheet);
	sheet?.addEventListener('click', (event) => {
		const t = event.target as Element;
		if (event.target === sheet || t.closest('[data-sheet-close]')) sheet.close();
		else if (t.closest('[data-sheet-dec]')) sheetQty = Math.max(1, sheetQty - 1);
		else if (t.closest('[data-sheet-inc]')) sheetQty = Math.min(MAX_QTY, sheetQty + 1);
		else return;
		updateSheet();
	});
	sheet?.querySelector('[data-sheet-form]')?.addEventListener('submit', (event) => {
		event.preventDefault();
		const dish = sheetDish ? dishes.get(sheetDish) : undefined;
		if (!dish || !sheetDish) return;
		const r = resolveOptions(dish.name, dish.options, sheetKeys());
		if (!r.ok) return;
		addLine(sheetDish, r.keys, sheetQty);
		sheet.close();
		if (dialog?.open) renderCart();
	});
	sheet?.addEventListener('close', () => {
		sheetDish = null;
		if (sheetReturn?.isConnected) sheetReturn.focus();
	});

	/* -------------------------------------------------------------- events */

	root.addEventListener('click', (event) => {
		const t = event.target as Element;
		const dishId = t.closest<HTMLElement>('[data-dish]')?.dataset.dish;
		if (dishId && t.closest('[data-inc]')) {
			if (hasOptions(dishId)) openSheet(dishId, t.closest<HTMLElement>('[data-inc]'));
			else setQty(dishId, qtyOfKey(dishId) + 1);
		} else if (dishId && t.closest('[data-dec]')) setQty(dishId, qtyOfKey(dishId) - 1);

		const line = t.closest<HTMLElement>('[data-line]');
		if (line && t.closest('[data-line-inc]')) setQty(line.dataset.line!, qtyOfKey(line.dataset.line!) + 1);
		else if (line && t.closest('[data-line-dec]')) setQty(line.dataset.line!, qtyOfKey(line.dataset.line!) - 1);

		const suggested = t.closest<HTMLElement>('[data-suggest-add]')?.dataset.suggestAdd;
		if (suggested) {
			if (hasOptions(suggested)) openSheet(suggested, null);
			else setQty(suggested, qtyOfKey(suggested) + 1);
		}

		if (t.closest('[data-cart-open]')) {
			renderCart();
			dialog?.showModal();
			void loadRewards();
		}
		if (t.closest('[data-code-apply]')) {
			if (rewardSelect) rewardSelect.value = '';
			if (!codeInput?.value.trim()) say('Type your code first.', 'error');
			else void quote();
		}
		if (t.closest('[data-cart-close]')) dialog?.close();
	});

	// Tap outside the panel closes it.
	dialog?.addEventListener('click', (event) => {
		if (event.target === dialog) dialog.close();
	});

	root.addEventListener('input', (event) => {
		const input = event.target as HTMLInputElement;
		if (input.matches('[data-line-note]')) {
			const key = input.closest<HTMLElement>('[data-line]')?.dataset.line;
			const line = lines.find((l) => keyOf(l) === key);
			if (line) {
				line.note = input.value.slice(0, 140);
				save();
			}
		}
		if (input.matches('[data-remember]')) {
			const me = read<Record<string, string>>(ME_KEY, {});
			me[input.name] = input.value;
			localStorage.setItem(ME_KEY, JSON.stringify(me));
		}
	});

	form?.addEventListener('change', (event) => {
		const name = (event.target as HTMLInputElement).name;
		if (name === 'payment' || name === 'tip') renderTotals();
		if (name === 'reward') {
			// One offer per order: picking a reward clears the code.
			if (codeInput) codeInput.value = '';
			void quote();
		}
	});

	// Enter in the code box applies the code instead of placing the order.
	codeInput?.addEventListener('keydown', (event) => {
		if (event.key !== 'Enter') return;
		event.preventDefault();
		applyButton?.click();
	});
	codeInput?.addEventListener('input', () => {
		if (!codeInput.value.trim() && discount && !rewardSelect?.value) void quote();
	});

	/* ------------------------------------------------- takeaway or table */

	// Two dropdowns, one choice: "Ordering for" above the menu, and the same field in the cart
	// (the one that's submitted). Remembered for a few hours so a reload doesn't reset it.
	const WHERE_KEY = 'serranos:where:v1';
	const WHERE_TTL = 3 * 60 * 60 * 1000;
	const host = root; // narrowed: functions below can't see the `if (root)`
	const whereTop = host.querySelector<HTMLSelectElement>('[data-where-top]');
	const whereCart = form?.querySelector<HTMLSelectElement>('[data-where]') ?? null;

	function applyWhere(value: string, remember: boolean) {
		const pick = [whereTop, whereCart].find((s) => s && [...s.options].some((o) => o.value === value && !o.disabled));
		if (!pick) return;
		for (const s of [whereTop, whereCart]) if (s) s.value = value;
		const option = [...pick.options].find((o) => o.value === value)!;
		const atTable = value !== 'pickup';
		const label = option.dataset.label;

		const phone = form?.querySelector<HTMLInputElement>('[data-phone]');
		if (phone) phone.required = !atTable;
		const optional = form?.querySelector<HTMLElement>('[data-phone-optional]');
		if (optional) optional.hidden = !atTable;
		const note = form?.querySelector<HTMLElement>('[data-where-note]');
		if (note) note.hidden = !atTable;
		const head = form?.querySelector<HTMLElement>('[data-where-label]');
		if (head) head.textContent = atTable ? `Table ${label}` : 'Takeaway';
		const title = host.querySelector<HTMLElement>('[data-where-title]');
		if (title) title.textContent = atTable ? `to table ${label}.` : 'ahead.';
		const lede = host.querySelector<HTMLElement>('[data-where-lede]');
		if (lede) lede.textContent = (atTable ? lede.dataset.table : lede.dataset.pickup) ?? lede.textContent;

		if (remember) localStorage.setItem(WHERE_KEY, JSON.stringify({ value, at: Date.now() }));
	}

	for (const s of [whereTop, whereCart]) s?.addEventListener('change', () => applyWhere(s.value, true));

	if (whereTop || whereCart) {
		// A table in the link (/?table=4) wins; otherwise the last choice from the past few hours.
		const fromUrl = new URL(location.href).searchParams.has('table');
		const saved = read<{ value: string; at: number } | null>(WHERE_KEY, null);
		applyWhere((whereTop ?? whereCart)!.value, fromUrl);
		// A saved table that no longer exists is simply ignored.
		if (!fromUrl && saved && Date.now() - saved.at < WHERE_TTL) applyWhere(saved.value, false);
	}

	// Prefill name / phone / email from last time.
	const me = read<Record<string, string>>(ME_KEY, {});
	for (const input of form?.querySelectorAll<HTMLInputElement>('[data-remember]') ?? []) {
		if (me[input.name]) input.value = me[input.name];
	}

	/* ------------------------------------------------------------ checkout */

	function showError(message: string) {
		if (!errorBox) return;
		errorBox.textContent = message;
		errorBox.hidden = false;
	}

	form?.addEventListener('submit', async (event) => {
		event.preventDefault();
		if (errorBox) errorBox.hidden = true;
		if (!lines.length) return;
		if (!form.reportValidity()) return;

		const body = new FormData(form);
		body.set('cart', JSON.stringify(lines));
		submit?.setAttribute('aria-busy', 'true');
		if (submit) submit.disabled = true;
		try {
			const res = await fetch(form.action, { method: 'POST', body, headers: { accept: 'application/json' } });
			const data = (await res.json().catch(() => ({}))) as {
				redirect?: string;
				order?: { id: string; number: number };
				error?: string;
				unavailable?: string[];
				discount?: boolean;
				reselect?: string;
			};
			if (res.ok && data.redirect) {
				if (data.order) {
					const recent = read<{ id: string; number: number; at: number }[]>(ORDERS_KEY, []);
					recent.unshift({ ...data.order, at: Date.now() });
					localStorage.setItem(ORDERS_KEY, JSON.stringify(recent.slice(0, 5)));
				}
				lines = [];
				save();
				location.assign(data.redirect);
				return;
			}
			if (data.unavailable?.length) {
				const gone = new Set(data.unavailable);
				lines = lines.filter((l) => !gone.has(l.id));
				for (const id of gone) {
					const dish = dishes.get(id);
					if (dish) {
						dish.available = false;
						dish.el.dataset.available = 'false';
						dish.el.querySelector('[data-stepper]')?.remove();
					}
				}
				save();
				render();
				renderCart();
			}
			if (data.reselect) {
				// That item's choices changed since it was added: take it out so it can be picked afresh.
				lines = lines.filter((l) => l.id !== data.reselect);
				save();
				render();
				renderCart();
			}
			if (data.discount) {
				// The code or reward was refused: drop it from the total so what's shown is what's charged,
				// and from the form, so trying again doesn't send it (and fail) again.
				discount = null;
				if (rewardSelect) rewardSelect.value = '';
				if (codeInput) codeInput.value = '';
				say(data.error ?? '', 'error');
				renderTotals();
			}
			showError(data.error ?? 'Something went wrong. Please try again.');
		} catch {
			showError('No connection. Check your internet and try again.');
		} finally {
			submit?.removeAttribute('aria-busy');
			updateSubmit();
		}
	});

	/* -------------------------------------------------- recent order banner */

	const recentBox = root.querySelector<HTMLElement>('[data-recent]');
	const recent = read<{ id: string; number: number; at: number }[]>(ORDERS_KEY, []).find(
		(o) => Date.now() - o.at < 4 * 60 * 60 * 1000,
	);
	if (recentBox && recent && /^[0-9a-f-]{36}$/i.test(recent.id)) {
		recentBox.textContent = `Your order #${recent.number} is in. `;
		const a = Object.assign(document.createElement('a'), { href: `/order/${recent.id}`, textContent: 'Track it' });
		recentBox.append(a);
		recentBox.hidden = false;
	}

	/* ------------------------------------------------------ order again */

	// Arriving from "Order again" (src/scripts/again.ts): its items are already in the cart.
	const againNote = root.querySelector<HTMLElement>('[data-cart-note]');
	const againRaw = sessionStorage.getItem(AGAIN_KEY);
	if (againRaw) {
		sessionStorage.removeItem(AGAIN_KEY);
		try {
			const again = JSON.parse(againRaw) as Again;
			const missing = [...new Set(again.items.filter((i) => !i.id || !lines.some((l) => l.id === i.id)).map((i) => i.name))];
			const added = again.items.length > missing.length;
			const gone = missing.length ? `${missing.join(', ')} ${missing.length === 1 ? 'isn’t' : 'aren’t'} available right now.` : '';
			const text = added ? `We’ve added your order #${again.number}, at today’s prices. ${gone}`.trim() : `Nothing from order #${again.number} is available right now.`;
			if (added && open && dialog && againNote) {
				againNote.textContent = text;
				againNote.hidden = false;
				renderCart();
				dialog.showModal();
				void loadRewards();
			} else if (recentBox) {
				recentBox.textContent = added ? `${text} It’s in your order for later.` : text;
				recentBox.classList.toggle('notice--ok', added);
				recentBox.hidden = false;
			}
		} catch {
			// A bad note is just ignored: the cart itself is already saved.
		}
	}
	dialog?.addEventListener('close', () => {
		if (againNote) againNote.hidden = true;
	});

	/* ------------------------------------------------- category scrollspy */

	const links = new Map<string, HTMLAnchorElement>();
	for (const a of root.querySelectorAll<HTMLAnchorElement>('[data-cat-link]')) links.set(a.dataset.catLink!, a);
	const spy = new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				if (!entry.isIntersecting) continue;
				const slug = (entry.target as HTMLElement).dataset.cat!;
				for (const [s, a] of links) a.setAttribute('aria-current', String(s === slug));
				links.get(slug)?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
			}
		},
		{ rootMargin: '-140px 0px -60% 0px' },
	);
	for (const section of root.querySelectorAll('[data-cat]')) spy.observe(section);

	render();
}

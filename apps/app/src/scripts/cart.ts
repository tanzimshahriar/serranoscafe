/**
 * The customer cart. Lives in localStorage; the server sees it once, at checkout, as a list of
 * item ids and quantities (prices are always worked out on the server).
 */

interface Line {
	id: string;
	qty: number;
	note?: string;
}

const root = document.querySelector<HTMLElement>('[data-order-menu]');

if (root) {
	const CART_KEY = 'serranos:cart:v1';
	const ME_KEY = 'serranos:me:v1';
	const ORDERS_KEY = 'serranos:orders:v1';
	const MAX_AGE = 12 * 60 * 60 * 1000;
	const open = root.dataset.open === 'true';

	const money = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' });
	const fmt = (cents: number) => money.format(cents / 100);

	/* ----------------------------------------------------------- menu data */

	const dishes = new Map<string, { name: string; price: number; available: boolean; el: HTMLElement }>();
	for (const el of root.querySelectorAll<HTMLElement>('[data-dish]')) {
		dishes.set(el.dataset.dish!, {
			name: el.dataset.name!,
			price: Number(el.dataset.price),
			available: el.dataset.available === 'true',
			el,
		});
	}

	/* --------------------------------------------------------------- state */

	const read = <T,>(key: string, fallback: T): T => {
		try {
			return JSON.parse(localStorage.getItem(key) ?? '') as T;
		} catch {
			return fallback;
		}
	};

	let lines: Line[] = (() => {
		const saved = read<{ lines: Line[]; at: number } | null>(CART_KEY, null);
		if (!saved || Date.now() - saved.at > MAX_AGE) return [];
		// Drop anything no longer on the menu or sold out since it was added.
		return saved.lines.filter((l) => dishes.get(l.id)?.available);
	})();

	const save = () => localStorage.setItem(CART_KEY, JSON.stringify({ lines, at: Date.now() }));
	const qtyOf = (id: string) => lines.find((l) => l.id === id)?.qty ?? 0;
	const count = () => lines.reduce((n, l) => n + l.qty, 0);
	const total = () => lines.reduce((n, l) => n + (dishes.get(l.id)?.price ?? 0) * l.qty, 0);

	function setQty(id: string, qty: number) {
		const q = Math.max(0, Math.min(30, qty));
		const line = lines.find((l) => l.id === id);
		if (q === 0) lines = lines.filter((l) => l.id !== id);
		else if (line) line.qty = q;
		else lines.push({ id, qty: q });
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

	/* -------------------------------------------------------------- render */

	const bar = root.querySelector<HTMLButtonElement>('[data-cart-open]');
	const barCount = root.querySelector<HTMLElement>('[data-cart-count]');
	const barTotal = root.querySelector<HTMLElement>('[data-cart-total]');
	const dialog = root.querySelector<HTMLDialogElement>('[data-cart]');
	const form = root.querySelector<HTMLFormElement>('[data-checkout]');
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
			stepper.querySelector<HTMLElement>('[data-dec]')!.hidden = q === 0;
			const qty = stepper.querySelector<HTMLElement>('[data-qty]')!;
			qty.hidden = q === 0;
			qty.textContent = String(q);
		}
	}

	function lineEl(line: Line) {
		const dish = dishes.get(line.id)!;
		const li = document.createElement('li');
		li.dataset.line = line.id;
		const name = Object.assign(document.createElement('span'), { className: 'line__name', textContent: dish.name });
		const price = Object.assign(document.createElement('span'), { className: 'line__price', textContent: fmt(dish.price * line.qty) });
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
		li.append(name, price, ctl);
		return li;
	}

	function renderCart() {
		if (!list) return;
		list.replaceChildren(...lines.map(lineEl));
		if (empty) empty.hidden = lines.length > 0;
		renderTotals();
	}

	function renderTotals() {
		if (sum) sum.textContent = fmt(payable());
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
		const payment = (form.elements.namedItem('payment') as RadioNodeList | HTMLInputElement | null)?.value;
		submitLabel.textContent = payment === 'stripe' && payable() > 0 ? `Pay ${fmt(payable())}` : 'Send to the kitchen';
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

	/* -------------------------------------------------------------- events */

	root.addEventListener('click', (event) => {
		const t = event.target as Element;
		const dish = t.closest<HTMLElement>('[data-dish]');
		if (dish && t.closest('[data-inc]')) setQty(dish.dataset.dish!, qtyOf(dish.dataset.dish!) + 1);
		else if (dish && t.closest('[data-dec]')) setQty(dish.dataset.dish!, qtyOf(dish.dataset.dish!) - 1);

		const line = t.closest<HTMLElement>('[data-line]');
		if (line && t.closest('[data-line-inc]')) setQty(line.dataset.line!, qtyOf(line.dataset.line!) + 1);
		else if (line && t.closest('[data-line-dec]')) setQty(line.dataset.line!, qtyOf(line.dataset.line!) - 1);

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
			const line = lines.find((l) => l.id === input.closest<HTMLElement>('[data-line]')?.dataset.line);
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
		if (name === 'payment') updateSubmit();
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
			if (data.discount) {
				// The code or reward was refused: drop it from the total so what's shown is what's charged.
				discount = null;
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

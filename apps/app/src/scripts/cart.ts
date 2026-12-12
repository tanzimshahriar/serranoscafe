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
		if (sum) sum.textContent = fmt(total());
		updateSubmit();
	}

	function updateSubmit() {
		if (!submitLabel || !form) return;
		const payment = (form.elements.namedItem('payment') as RadioNodeList | HTMLInputElement | null)?.value;
		submitLabel.textContent = payment === 'stripe' ? `Pay ${fmt(total())}` : 'Send to the kitchen';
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
		if ((event.target as HTMLInputElement).name === 'payment') updateSubmit();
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

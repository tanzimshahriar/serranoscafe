/**
 * Progressive enhancement for every form and refresh button in the app.
 *
 * - `<form method="post" data-enhance>` posts over fetch. The server re-renders the page and
 *   answers with HTML; each element marked `data-region` (matched by id) is swapped in place.
 *   One request per action. Without JavaScript the same form does a normal post/redirect/get.
 * - `<button data-refresh>` re-fetches the current page and swaps its regions. This and a full
 *   page reload are the only ways data refreshes: there is no polling.
 * - `data-confirm="…"` on a form or submit button asks first.
 * - `data-autosubmit` on a form submits it whenever one of its inputs changes (toggles).
 */

const toasts = (() => {
	let el = document.querySelector<HTMLElement>('.toasts');
	if (!el) {
		el = document.createElement('div');
		el.className = 'toasts';
		el.setAttribute('role', 'status');
		el.setAttribute('aria-live', 'polite');
		document.body.append(el);
	}
	return el;
})();

export function toast(message: string, kind: 'ok' | 'error' = 'ok') {
	const t = document.createElement('div');
	t.className = 'toast';
	t.dataset.kind = kind;
	t.textContent = message;
	toasts.append(t);
	setTimeout(() => {
		t.classList.add('is-leaving');
		t.addEventListener('animationend', () => t.remove(), { once: true });
	}, kind === 'error' ? 6000 : 3200);
}

function stampUpdated() {
	const now = new Date().toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
	for (const el of document.querySelectorAll<HTMLElement>('[data-updated]')) el.textContent = `Updated ${now}`;
}

/**
 * Swaps `[data-region]` elements from the response into the live page: all of them, or only
 * the ids listed in `only` (a form's `data-target`), so unsaved edits elsewhere survive.
 */
function applyHtml(html: string, only?: string[]) {
	const doc = new DOMParser().parseFromString(html, 'text/html');
	for (const fresh of doc.querySelectorAll<HTMLElement>('[data-region][id]')) {
		if (only && fresh.id !== 'flash' && !only.includes(fresh.id)) continue;
		const current = document.getElementById(fresh.id);
		if (current) current.replaceWith(document.importNode(fresh, true));
	}
	const flash = doc.querySelector<HTMLElement>('[data-flash]');
	if (flash?.textContent) toast(flash.textContent, flash.dataset.flash === 'error' ? 'error' : 'ok');
	const title = doc.querySelector('title')?.textContent;
	if (title) document.title = title;
	stampUpdated();
	document.dispatchEvent(new CustomEvent('app:swapped'));
}

function busy(els: Iterable<Element>, on: boolean) {
	for (const el of els) on ? el.setAttribute('aria-busy', 'true') : el.removeAttribute('aria-busy');
}

async function request(url: string, init: RequestInit, only?: string[]) {
	const res = await fetch(url, {
		...init,
		credentials: 'same-origin',
		headers: { 'x-enhance': '1', ...(init.headers ?? {}) },
	});
	const redirect = res.headers.get('x-redirect');
	if (redirect) {
		location.assign(redirect);
		return;
	}
	if (res.redirected && new URL(res.url).pathname !== location.pathname) {
		// e.g. the session expired and middleware sent us to /login.
		location.assign(res.url);
		return;
	}
	if (res.status === 403) {
		toast('You don’t have access to do that.', 'error');
		return;
	}
	if (!res.ok && !(res.headers.get('content-type') ?? '').includes('text/html')) {
		toast('Something went wrong. Please try again.', 'error');
		return;
	}
	applyHtml(await res.text(), only);
}

document.addEventListener('submit', async (event) => {
	const form = event.target as HTMLFormElement;
	// getAttribute, not form.method / form.action: a field named "method" or "action" shadows those.
	if (!form.matches('form[data-enhance]') || (form.getAttribute('method') ?? '').toLowerCase() !== 'post') return;
	const submitter = (event as SubmitEvent).submitter as HTMLButtonElement | null;
	const question = submitter?.dataset.confirm ?? form.dataset.confirm;
	if (question && !confirm(question)) {
		event.preventDefault();
		return;
	}
	event.preventDefault();
	if (form.getAttribute('aria-busy') === 'true') return;

	const body = new FormData(form, submitter);
	const region = form.dataset.target ? document.getElementById(form.dataset.target) : form.closest('[data-region]');
	busy([form, ...(region ? [region] : [])], true);
	try {
		const only = form.dataset.target?.split(',').map((s) => s.trim()).filter(Boolean);
		await request(form.getAttribute('action') || location.href, { method: 'POST', body }, only);
	} catch {
		toast('No connection. Check the internet and try again.', 'error');
	} finally {
		busy([form, ...(region ? [region] : [])], false);
	}
});

/* Plain (non-enhanced) forms still get their confirm prompt. */
document.addEventListener(
	'submit',
	(event) => {
		const form = event.target as HTMLFormElement;
		if (form.matches('[data-enhance]')) return;
		const submitter = (event as SubmitEvent).submitter as HTMLElement | null;
		const question = submitter?.dataset.confirm ?? form.dataset.confirm;
		if (question && !confirm(question)) event.preventDefault();
	},
	true,
);

document.addEventListener('change', (event) => {
	const input = event.target as HTMLInputElement;
	const form = input.form;
	if (form?.hasAttribute('data-autosubmit') && !input.hasAttribute('data-no-autosubmit')) form.requestSubmit();
});

document.addEventListener('click', async (event) => {
	const button = (event.target as Element).closest<HTMLButtonElement>('[data-refresh]');
	if (!button) return;
	event.preventDefault();
	if (button.getAttribute('aria-busy') === 'true') return;
	const regions = document.querySelectorAll('[data-region]');
	busy([button, ...regions], true);
	try {
		await request(location.href, { method: 'GET' });
	} catch {
		toast('No connection. Check the internet and try again.', 'error');
	} finally {
		busy([button, ...document.querySelectorAll('[data-region]')], false);
	}
});

/* "R" refreshes, like a browser reload but without losing scroll position. */
document.addEventListener('keydown', (event) => {
	if (event.key !== 'r' || event.metaKey || event.ctrlKey || event.altKey) return;
	const target = event.target as HTMLElement;
	if (target.closest('input, textarea, select, [contenteditable]')) return;
	document.querySelector<HTMLButtonElement>('[data-refresh]')?.click();
});

/* A flash carried in the URL after a no-JS redirect: show it once, then tidy the address bar. */
const initial = document.querySelector<HTMLElement>('[data-flash]');
if (initial?.textContent) toast(initial.textContent, initial.dataset.flash === 'error' ? 'error' : 'ok');
const url = new URL(location.href);
if (url.searchParams.has('flash')) {
	url.searchParams.delete('flash');
	history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}

/* Elapsed-time labels ("8 min") tick locally. No network involved. */
function tick() {
	const now = Date.now();
	for (const el of document.querySelectorAll<HTMLElement>('[data-since]')) {
		const mins = Math.max(0, Math.floor((now - Number(el.dataset.since)) / 60000));
		el.textContent = mins < 1 ? 'just now' : mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
		el.dataset.late = String(mins >= Number(el.dataset.lateAfter ?? 15));
	}
}
tick();
setInterval(tick, 30_000);
document.addEventListener('app:swapped', tick);

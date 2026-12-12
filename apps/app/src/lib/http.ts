/**
 * Form handling. Every mutation is a plain HTML form POST, so it works without JavaScript.
 * With JavaScript (src/scripts/enhance.ts) the same POST goes over fetch with `x-enhance: 1`;
 * the page answers with its freshly rendered HTML and only the changed regions are swapped in.
 * One request per action, no polling.
 */
import type { AstroGlobal } from 'astro';

export type FlashKind = 'ok' | 'error';
export interface Flash {
	kind: FlashKind;
	message: string;
}

export const isEnhanced = (request: Request) => request.headers.get('x-enhance') === '1';

/** The flash message for this render: from the POST just handled, or carried in the URL after a redirect. */
export function readFlash(url: URL): Flash | null {
	const raw = url.searchParams.get('flash');
	if (!raw) return null;
	const [kind, ...rest] = raw.split(':');
	const message = rest.join(':').slice(0, 200);
	return (kind === 'ok' || kind === 'error') && message ? { kind, message } : null;
}

const withFlash = (target: string | URL, flash: Flash | null, base: URL) => {
	const url = new URL(target, base);
	url.searchParams.delete('flash');
	if (flash) url.searchParams.set('flash', `${flash.kind}:${flash.message}`);
	return url.pathname + url.search;
};

/**
 * Finishes a POST. Plain form posts redirect (post/redirect/get). Enhanced posts either keep
 * rendering this page (`stay`) or get told where to go next via `x-redirect`.
 */
export function afterPost(Astro: AstroGlobal, flash: Flash | null, to?: string): Response | null {
	if (isEnhanced(Astro.request)) {
		if (!to) return null;
		return new Response(null, { status: 204, headers: { 'x-redirect': withFlash(to, flash, Astro.url) } });
	}
	return Astro.redirect(withFlash(to ?? Astro.url.pathname + Astro.url.search, flash, Astro.url), 303);
}

export const ok = (message: string): Flash => ({ kind: 'ok', message });
export const fail = (message: string): Flash => ({ kind: 'error', message });

/* ---------------------------------------------------------------- fields */

export const str = (fd: FormData, name: string, max = 500) => {
	const v = fd.get(name);
	return typeof v === 'string' ? v.trim().slice(0, max) : '';
};
export const bool = (fd: FormData, name: string) => fd.get(name) === 'on' || fd.get(name) === 'true' || fd.get(name) === '1';
export const int = (fd: FormData, name: string, min: number, max: number, fallback: number) => {
	const n = Number(str(fd, name, 12));
	return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

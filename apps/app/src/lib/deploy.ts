/**
 * The website is static: prices are baked in at build time. When the menu changes, this calls
 * the website project's deploy hook and the site rebuilds (≈1–2 min) with the new menu.
 * Vercel and Cloudflare Pages both expose deploy hooks as a POST to a secret URL.
 */
import { WEBSITE_DEPLOY_HOOK_URL } from 'astro:env/server';
import { setSetting } from './settings';
import { audit } from './audit';
import type { SessionUser } from './auth';

export const deployConfigured = () => Boolean(WEBSITE_DEPLOY_HOOK_URL);

export async function rebuildWebsite(actor: SessionUser, reason: string): Promise<{ ok: boolean; error?: string }> {
	if (!WEBSITE_DEPLOY_HOOK_URL) return { ok: false, error: 'No deploy hook configured (WEBSITE_DEPLOY_HOOK_URL).' };
	let ok = false;
	let error: string | undefined;
	try {
		const res = await fetch(WEBSITE_DEPLOY_HOOK_URL, { method: 'POST', signal: AbortSignal.timeout(8000) });
		ok = res.ok;
		if (!ok) error = `Deploy hook answered ${res.status}`;
	} catch (err) {
		error = err instanceof Error ? err.message : String(err);
	}
	await setSetting('website', {
		lastDeployAt: Date.now(),
		lastDeployBy: actor.email,
		lastDeployReason: reason,
		lastDeployOk: ok,
		lastDeployError: error,
	});
	await audit(actor, ok ? 'website.rebuild' : 'website.rebuild_failed', 'website', null, { reason, error });
	return { ok, error };
}

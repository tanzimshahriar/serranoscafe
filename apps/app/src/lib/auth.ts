/**
 * Better Auth: email + password accounts for customers, staff and admins. Runs unchanged on
 * Vercel and Cloudflare Workers. Roles live in `user.role` and are only ever changed by an admin
 * (src/pages/admin/team.astro); sign-up cannot set them.
 */
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { account, rateLimit, session, user, verification, type Role } from '@serranos/db/schema';
import { BETTER_AUTH_SECRET, PUBLIC_APP_URL } from 'astro:env/server';
import { getDb } from './db';
import { sendEmail } from './email';
import { passwordResetEmail } from './email-templates';
import { awardSignupBonus } from './rewards';

if (!BETTER_AUTH_SECRET && !import.meta.env.DEV) throw new Error('BETTER_AUTH_SECRET is not set');
/**
 * The secret signs every session cookie, so a short one weakens every sign-in. Flagged on the
 * admin's Settings page rather than refusing to start, so a deploy never takes ordering down.
 */
export const authSecretStrong = () => import.meta.env.DEV || (BETTER_AUTH_SECRET ?? '').length >= 32;

export const auth = betterAuth({
	appName: 'Serranos Cafe',
	baseURL: PUBLIC_APP_URL,
	basePath: '/api/auth',
	secret: BETTER_AUTH_SECRET || 'dev-only-secret-do-not-use-in-production-000',
	trustedOrigins: [PUBLIC_APP_URL],
	database: drizzleAdapter(getDb(), {
		provider: 'sqlite',
		schema: { user, session, account, verification, rateLimit },
	}),
	user: {
		additionalFields: {
			role: { type: 'string', required: false, defaultValue: 'customer', input: false },
		},
	},
	databaseHooks: {
		user: {
			create: {
				// Welcome points, if the rewards programme gives them. Never blocks the sign-up.
				async after(created) {
					await awardSignupBonus(created.id).catch((err) => console.error('signup bonus failed', err));
				},
			},
		},
	},
	emailAndPassword: {
		enabled: true,
		minPasswordLength: 10,
		maxPasswordLength: 128,
		autoSignIn: true,
		revokeSessionsOnPasswordReset: true,
		resetPasswordTokenExpiresIn: 60 * 30,
		async sendResetPassword({ user, url }) {
			const mail = passwordResetEmail({ name: user.name, url });
			await sendEmail({ to: user.email, ...mail });
		},
	},
	session: {
		expiresIn: 60 * 60 * 24 * 30,
		updateAge: 60 * 60 * 24,
		// Signed cookie copy of the session: most requests never touch the database to check who you are.
		// Short, so a revoked staff account loses access within a minute.
		cookieCache: { enabled: true, maxAge: 60 },
	},
	rateLimit: {
		enabled: true,
		storage: 'database',
		window: 60,
		max: 60,
		customRules: {
			'/sign-in/email': { window: 60, max: 5 },
			'/sign-up/email': { window: 60, max: 5 },
			'/request-password-reset': { window: 300, max: 3 },
		},
	},
	advanced: {
		cookiePrefix: 'serranos',
		useSecureCookies: !import.meta.env.DEV,
		ipAddress: { ipAddressHeaders: ['x-vercel-forwarded-for', 'cf-connecting-ip', 'x-forwarded-for'] },
	},
});

export interface SessionUser {
	id: string;
	name: string;
	email: string;
	role: Role;
}

export const isStaff = (u: SessionUser | null | undefined): u is SessionUser => u?.role === 'admin' || u?.role === 'staff';
export const isAdmin = (u: SessionUser | null | undefined): u is SessionUser => u?.role === 'admin';

/** Only same-site relative paths, so `?next=` can never send someone to another site. */
export function safeNext(next: string | null | undefined, fallback = '/account'): string {
	if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return fallback;
	return next;
}

/** Copies Better Auth's Set-Cookie headers onto an outgoing response. */
export function forwardCookies(from: Headers, to: Headers) {
	for (const cookie of from.getSetCookie()) to.append('set-cookie', cookie);
}

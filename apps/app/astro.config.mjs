// @ts-check
import { defineConfig, envField } from 'astro/config';
import vercel from '@astrojs/vercel';
import { fonts } from '@serranos/brand/fonts';

const secret = (optional = true) => envField.string({ context: 'server', access: 'secret', optional });

// https://astro.build/config
export default defineConfig({
	site: process.env.PUBLIC_APP_URL || 'http://localhost:4322',
	output: 'server',
	// Swap for `@astrojs/cloudflare` when moving to Cloudflare. Nothing else in the app is Vercel-specific
	// except the image storage driver (src/lib/storage.ts) and the database driver (packages/db).
	adapter: vercel({
		imageService: true,
		// Sending a newsletter campaign runs in batches inside one request.
		maxDuration: 60,
	}),
	// One .env at the repo root for both apps and the db scripts.
	vite: { envDir: '../../' },
	server: { port: 4322 },
	security: {
		// Rejects cross-site form POSTs (CSRF). On by default; stated so nobody turns it off by accident.
		checkOrigin: true,
		// Every script and stylesheet Astro emits is hashed into the policy; nothing else may run.
		// Inline style *attributes* are allowed (photo focus points), scripts are not.
		csp: {
			algorithm: 'SHA-256',
			directives: [
				"default-src 'self'",
				"img-src 'self' data: blob: https://*.public.blob.vercel-storage.com",
				"connect-src 'self'",
				"font-src 'self'",
				"form-action 'self' https://checkout.stripe.com",
				"base-uri 'self'",
				"object-src 'none'",
			],
			// Stylesheets from our origin; inline style="" attributes (photo focus points, progress bars).
			styleDirective: { resources: [{ resource: "'self'", kind: 'element' }, { resource: "'unsafe-inline'", kind: 'attribute' }] },
			scriptDirective: { resources: ["'self'"] },
		},
	},
	image: {
		remotePatterns: [{ protocol: 'https', hostname: '**.public.blob.vercel-storage.com' }],
	},
	fonts,
	// No Markdown here; Shiki's inline styles would only fight the CSP.
	markdown: { syntaxHighlight: false },
	devToolbar: { enabled: false },
	env: {
		schema: {
			PUBLIC_APP_URL: envField.string({ context: 'server', access: 'public', default: 'http://localhost:4322' }),
			PUBLIC_SITE_URL: envField.string({ context: 'server', access: 'public', default: 'http://localhost:4321' }),
			TURSO_DATABASE_URL: secret(),
			TURSO_AUTH_TOKEN: secret(),
			BETTER_AUTH_SECRET: secret(),
			STRIPE_SECRET_KEY: secret(),
			STRIPE_WEBHOOK_SECRET: secret(),
			BLOB_READ_WRITE_TOKEN: secret(),
			RESEND_API_KEY: secret(),
			EMAIL_FROM: secret(),
			EMAIL_REPLY_TO: secret(),
			WEBSITE_DEPLOY_HOOK_URL: secret(),
		},
	},
});

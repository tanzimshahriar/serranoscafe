// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { fonts } from '@serranos/brand/fonts';

// https://astro.build/config
export default defineConfig({
	// Swap for the cafe's real domain before going live.
	site: 'https://serranoscafe.com.au',
	integrations: [sitemap()],
	// One page, small stylesheet: inline it and skip the render-blocking request.
	build: { inlineStylesheets: 'always' },
	// Menu photos uploaded from the admin live in Vercel Blob (later Cloudflare R2). Astro fetches
	// and optimises them at build time, so visitors still get local AVIF/WebP at the right sizes.
	image: {
		remotePatterns: [
			{ protocol: 'https', hostname: '**.public.blob.vercel-storage.com' },
			...(process.env.PUBLIC_IMAGE_HOST ? [{ protocol: 'https', hostname: process.env.PUBLIC_IMAGE_HOST }] : []),
		],
	},
	vite: { envDir: '../../' },
	fonts,
});

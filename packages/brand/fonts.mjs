// @ts-check
/**
 * The three Serranos typefaces, self-hosted from Fontsource. Both the website and the
 * ordering app pass this to `fonts` in astro.config.mjs, so the two always match.
 */
import { fontProviders } from 'astro/config';

/** @param {string} pkg @param {string} file */
const file = (pkg, file) => new URL(`./files/${file}`, import.meta.resolve(`@fontsource/${pkg}`));

/** @type {import('astro').AstroUserConfig['fonts']} */
export const fonts = [
	{
		provider: fontProviders.local(),
		name: 'Young Serif',
		cssVariable: '--font-display',
		fallbacks: ['Georgia', 'serif'],
		options: {
			variants: [{ src: [file('young-serif', 'young-serif-latin-400-normal.woff2')], weight: 400, style: 'normal' }],
		},
	},
	{
		provider: fontProviders.local(),
		name: 'Familjen Grotesk',
		cssVariable: '--font-body',
		fallbacks: ['Helvetica Neue', 'Arial', 'sans-serif'],
		options: {
			variants: [
				{ src: [file('familjen-grotesk', 'familjen-grotesk-latin-400-normal.woff2')], weight: 400, style: 'normal' },
				{ src: [file('familjen-grotesk', 'familjen-grotesk-latin-400-italic.woff2')], weight: 400, style: 'italic' },
				{ src: [file('familjen-grotesk', 'familjen-grotesk-latin-600-normal.woff2')], weight: 600, style: 'normal' },
			],
		},
	},
	{
		provider: fontProviders.local(),
		name: 'DM Mono',
		cssVariable: '--font-mono',
		fallbacks: ['ui-monospace', 'monospace'],
		options: {
			variants: [{ src: [file('dm-mono', 'dm-mono-latin-400-normal.woff2')], weight: 400, style: 'normal' }],
		},
	},
];

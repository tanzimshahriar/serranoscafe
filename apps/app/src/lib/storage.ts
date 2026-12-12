/**
 * Image storage behind one small interface. Vercel Blob today; Cloudflare R2 later
 * (put → `env.BUCKET.put(key, body, { httpMetadata: { contentType } })`, served from the
 * bucket's public domain). Pages only ever call `getStorage()`.
 */
import { del, put } from '@vercel/blob';
import { BLOB_READ_WRITE_TOKEN } from 'astro:env/server';

export interface ImageStorage {
	put(key: string, body: ArrayBuffer, contentType: string): Promise<{ url: string; key: string }>;
	delete(urlOrKey: string): Promise<void>;
}

const vercelBlob = (token: string): ImageStorage => ({
	async put(key, body, contentType) {
		const blob = await put(key, body, { access: 'public', contentType, token, addRandomSuffix: true, cacheControlMaxAge: 31_536_000 });
		return { url: blob.url, key: blob.url };
	},
	async delete(urlOrKey) {
		await del(urlOrKey, { token });
	},
});

export function getStorage(): ImageStorage | null {
	return BLOB_READ_WRITE_TOKEN ? vercelBlob(BLOB_READ_WRITE_TOKEN) : null;
}

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/** Checks the file's actual bytes, not the type the browser claimed. */
export function sniffImage(buf: ArrayBuffer): { type: string; ext: string } | null {
	const b = new Uint8Array(buf.slice(0, 16));
	if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg' };
	if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { type: 'image/png', ext: 'png' };
	const ascii = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
	if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { type: 'image/webp', ext: 'webp' };
	if (ascii(4, 8) === 'ftyp' && /avif|avis/.test(ascii(8, 12))) return { type: 'image/avif', ext: 'avif' };
	return null;
}

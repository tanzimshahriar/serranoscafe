/** URL-safe random secret (default 24 bytes = 192 bits). Web Crypto, so it runs on Node and Workers. */
export function randomToken(bytes = 24): string {
	const buf = crypto.getRandomValues(new Uint8Array(bytes));
	let bin = '';
	for (const b of buf) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

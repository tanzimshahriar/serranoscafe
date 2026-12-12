import QRCode from 'qrcode';
import { PUBLIC_APP_URL } from 'astro:env/server';

export const tableUrl = (token: string) => `${PUBLIC_APP_URL}/t/${token}`;

/** Crisp vector QR in the brand's ink, transparent background. Generated on the server; no client library. */
export function qrSvg(text: string): Promise<string> {
	return QRCode.toString(text, {
		type: 'svg',
		margin: 0,
		errorCorrectionLevel: 'M',
		color: { dark: '#14110eff', light: '#00000000' },
	});
}

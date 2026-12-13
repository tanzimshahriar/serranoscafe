/**
 * Branded emails. Table layout and inline styles, because that is what every mail client
 * renders. Every value interpolated into HTML goes through `esc`.
 */
import { formatMoney } from '@serranos/db/money';
import { optionsLabel, type ChosenOption } from '@serranos/db/options';

const C = {
	paper: '#f3ede3',
	paper2: '#ebe3d6',
	ink: '#14110e',
	muted: '#6e665d',
	timber: '#c37a3c',
	timberText: '#94531f',
	line: '#ddd2c2',
};
const serif = "Georgia, 'Times New Roman', serif";
const sans = "'Helvetica Neue', Helvetica, Arial, sans-serif";
const mono = "ui-monospace, Menlo, Consolas, monospace";

export const esc = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const button = (href: string, label: string) =>
	`<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 20px"><tr><td style="background:${C.ink};border-radius:999px">` +
	`<a href="${esc(href)}" style="display:inline-block;padding:14px 26px;font:600 15px/1 ${sans};color:${C.paper};text-decoration:none;border-radius:999px">${esc(label)} &nbsp;↗</a>` +
	`</td></tr></table>`;

const p = (html: string) => `<p style="margin:0 0 16px;font:16px/1.55 ${sans};color:${C.ink}">${html}</p>`;
const h = (text: string) => `<h1 style="margin:0 0 18px;font:400 34px/1.05 ${serif};letter-spacing:-0.02em;color:${C.ink}">${esc(text)}</h1>`;
const h2 = (text: string) => `<h2 style="margin:24px 0 12px;font:400 24px/1.1 ${serif};color:${C.ink}">${esc(text)}</h2>`;

function layout(opts: { preheader?: string; body: string; footer?: string }) {
	return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>Serranos Cafe</title></head>
<body style="margin:0;padding:0;background:${C.paper2}">
${opts.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(opts.preheader)}&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.paper2}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:${C.paper};border-radius:18px;overflow:hidden">
<tr><td style="background:${C.ink};padding:22px 32px;font:400 22px/1 ${serif};color:${C.paper};letter-spacing:-0.01em">serranos <span style="color:${C.timber}">/</span> cafe</td></tr>
<tr><td style="padding:36px 32px 20px">${opts.body}</td></tr>
<tr><td style="padding:20px 32px 30px;border-top:1px solid ${C.line};font:12px/1.6 ${mono};color:${C.muted}">
62 Wickford Road, Tarneit VIC 3029 · Tarneit Gardens Shopping Centre<br>100% halal brunch &amp; specialty coffee${opts.footer ? `<br><br>${opts.footer}` : ''}
</td></tr></table></td></tr></table></body></html>`;
}

/* ---------------------------------------------------------- newsletter */

export function confirmSubscriptionEmail(opts: { confirmUrl: string; name?: string | null }) {
	const greeting = opts.name ? `Hi ${esc(opts.name)},` : 'Hi,';
	const plainGreeting = opts.name ? `Hi ${opts.name},` : 'Hi,';
	return {
		subject: 'Confirm your Serranos newsletter sign-up',
		html: layout({
			preheader: 'One tap and you are on the list for specials and new dishes.',
			body:
				h('One tap and you’re in.') +
				p(`${greeting} thanks for signing up to hear about new dishes, specials and what’s on at Serranos.`) +
				button(opts.confirmUrl, 'Yes, sign me up') +
				p(`<span style="color:${C.muted};font-size:14px">Didn’t sign up? Ignore this email and you won’t hear from us.</span>`),
		}),
		text: `${plainGreeting} confirm your Serranos newsletter sign-up:\n\n${opts.confirmUrl}\n\nDidn't sign up? Ignore this email and you won't hear from us.`,
	};
}

/**
 * Campaign body format, kept deliberately small so the admin can't break the layout:
 * blank line = new paragraph, "# " = heading, a line that is only a URL = button,
 * "[Label](https://…)" on its own line = button with that label.
 */
export function renderCampaignBody(body: string): { html: string; text: string } {
	const blocks = body.replace(/\r\n/g, '\n').trim().split(/\n{2,}/);
	const html = blocks
		.map((block) => {
			const line = block.trim();
			const link = line.match(/^\[([^\]]{1,60})\]\((https:\/\/[^\s)]+)\)$/);
			if (link) return button(link[2], link[1]);
			if (/^https:\/\/\S+$/.test(line)) return button(line, 'Take a look');
			if (line.startsWith('# ')) return h2(line.slice(2));
			return p(esc(line).replace(/\n/g, '<br>'));
		})
		.join('');
	const text = blocks
		.map((b) => b.trim().replace(/^# /, '').replace(/^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)$/, '$1: $2'))
		.join('\n\n');
	return { html, text };
}

export function campaignEmail(opts: { subject: string; preheader?: string | null; body: string; unsubscribeUrl: string }) {
	const { html, text } = renderCampaignBody(opts.body);
	return {
		subject: opts.subject,
		html: layout({
			preheader: opts.preheader ?? undefined,
			body: h(opts.subject) + html,
			footer: `You’re getting this because you signed up to the Serranos newsletter. <a href="${esc(opts.unsubscribeUrl)}" style="color:${C.timberText}">Unsubscribe</a>`,
		}),
		text: `${opts.subject}\n\n${text}\n\n—\nSerranos Cafe, 62 Wickford Road, Tarneit VIC 3029\nUnsubscribe: ${opts.unsubscribeUrl}`,
	};
}

/* ---------------------------------------------------------------- auth */

export function passwordResetEmail(opts: { name: string; url: string }) {
	return {
		subject: 'Reset your Serranos password',
		html: layout({
			preheader: 'This link works for 30 minutes.',
			body:
				h('Reset your password') +
				p(`Hi ${esc(opts.name)}, tap below to choose a new password. The link works for 30 minutes.`) +
				button(opts.url, 'Choose a new password') +
				p(`<span style="color:${C.muted};font-size:14px">Didn’t ask for this? You can ignore this email; your password hasn’t changed.</span>`),
		}),
		text: `Hi ${opts.name}, choose a new Serranos password (link works for 30 minutes):\n\n${opts.url}\n\nDidn't ask for this? Ignore this email; your password hasn't changed.`,
	};
}

/* --------------------------------------------------------------- order */

export function orderEmail(opts: {
	number: number;
	type: 'dine_in' | 'pickup';
	tableLabel?: string | null;
	items: { name: string; quantity: number; lineTotalCents: number; options?: ChosenOption[] | null }[];
	discountCents?: number;
	discountLabel?: string | null;
	tipCents?: number;
	totalCents: number;
	paid: boolean;
	pickupMinutes: number;
	url: string;
}) {
	const where =
		opts.type === 'dine_in'
			? `We’ll bring it to table ${esc(opts.tableLabel ?? '')}.`
			: `It’ll be ready at the counter in about ${opts.pickupMinutes} minutes.`;
	const rows = opts.items
		.map(
			(i) =>
				`<tr><td style="padding:8px 0;border-bottom:1px solid ${C.line};font:15px/1.4 ${sans};color:${C.ink}">${i.quantity} × ${esc(i.name)}${i.options?.length ? `<br><span style="font-size:13px;color:${C.muted}">${esc(optionsLabel(i.options))}</span>` : ''}</td>` +
				`<td align="right" style="padding:8px 0;border-bottom:1px solid ${C.line};font:15px/1.4 ${mono};color:${C.ink}">${formatMoney(i.lineTotalCents)}</td></tr>`,
		)
		.join('');
	const discount = opts.discountCents
		? `<tr><td style="padding:8px 0;border-bottom:1px solid ${C.line};font:15px/1.4 ${sans};color:${C.ink}">${esc(opts.discountLabel ?? 'Discount')}</td>` +
			`<td align="right" style="padding:8px 0;border-bottom:1px solid ${C.line};font:15px/1.4 ${mono};color:${C.ink}">−${formatMoney(opts.discountCents)}</td></tr>`
		: '';
	const tip = opts.tipCents
		? `<tr><td style="padding:8px 0;border-bottom:1px solid ${C.line};font:15px/1.4 ${sans};color:${C.ink}">Tip for the team</td>` +
			`<td align="right" style="padding:8px 0;border-bottom:1px solid ${C.line};font:15px/1.4 ${mono};color:${C.ink}">${formatMoney(opts.tipCents)}</td></tr>`
		: '';
	const discountText = opts.discountCents ? `\n${opts.discountLabel ?? 'Discount'}  -${formatMoney(opts.discountCents)}` : '';
	const tipText = opts.tipCents ? `\nTip for the team  ${formatMoney(opts.tipCents)}` : '';
	return {
		subject: `Order #${opts.number} is in. Thanks!`,
		html: layout({
			preheader: where.replace(/&#39;|’/g, "'"),
			body:
				`<p style="margin:0 0 6px;font:12px/1 ${mono};letter-spacing:.08em;text-transform:uppercase;color:${C.timberText}">Order #${opts.number}</p>` +
				h('We’ve got it.') +
				p(where) +
				`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 18px">${rows}${discount}${tip}` +
				`<tr><td style="padding:12px 0;font:600 16px/1 ${sans}">Total ${opts.paid ? '(paid)' : '(pay at the counter)'}</td><td align="right" style="padding:12px 0;font:600 16px/1 ${mono}">${formatMoney(opts.totalCents)}</td></tr></table>` +
				button(opts.url, 'Track your order'),
		}),
		text: `Order #${opts.number}. ${where.replace(/’/g, "'")}\n\n${opts.items.map((i) => `${i.quantity} x ${i.name}${i.options?.length ? ` (${optionsLabel(i.options)})` : ''}  ${formatMoney(i.lineTotalCents)}`).join('\n')}${discountText}${tipText}\nTotal ${formatMoney(opts.totalCents)} ${opts.paid ? '(paid)' : '(pay at the counter)'}\n\nTrack it: ${opts.url}`,
	};
}

/** Sent when the kitchen marks a pickup order ready: the customer's page doesn't update by itself. */
export function orderReadyEmail(opts: { number: number; name: string; url: string }) {
	return {
		subject: `Order #${opts.number} is ready to collect`,
		html: layout({
			preheader: 'Come grab it from the counter.',
			body:
				`<p style="margin:0 0 6px;font:12px/1 ${mono};letter-spacing:.08em;text-transform:uppercase;color:${C.timberText}">Order #${opts.number}</p>` +
				h('Ready for you.') +
				p(`Hi ${esc(opts.name)}, your order is waiting at the counter. Give us your name and order number <strong>#${opts.number}</strong>.`) +
				button(opts.url, 'See your order'),
		}),
		text: `Hi ${opts.name}, order #${opts.number} is ready at the counter. Give us your name and order number.\n\n${opts.url}`,
	};
}

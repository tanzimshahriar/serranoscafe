/**
 * The whole data model. SQLite dialect, so the same schema and migrations run on Turso (today,
 * on Vercel) and Cloudflare D1 (later). Rules that keep it portable:
 *
 * - Money is integer cents. Never floats.
 * - Timestamps are integer milliseconds (`timestamp_ms`).
 * - Multi-statement writes use `db.batch()`, which both drivers run atomically. D1 has no
 *   interactive transactions, so nothing here relies on them.
 */
import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { ChosenOption, OptionGroup } from './options.ts';

const id = () =>
	text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID());
const createdAt = () =>
	integer('created_at', { mode: 'timestamp_ms' })
		.notNull()
		.$defaultFn(() => new Date());
const updatedAt = () =>
	integer('updated_at', { mode: 'timestamp_ms' })
		.notNull()
		.$defaultFn(() => new Date())
		.$onUpdateFn(() => new Date());
const bool = (name: string) => integer(name, { mode: 'boolean' });

/* ------------------------------------------------------------------ auth */
/* Better Auth's tables (core + database rate limiting). Property names are what Better Auth
   reads; column names are ours. `role` is ours too: Better Auth never lets a sign-up set it. */

export const ROLES = ['admin', 'staff', 'customer'] as const;
export type Role = (typeof ROLES)[number];

export const user = sqliteTable('user', {
	id: id(),
	name: text('name').notNull(),
	email: text('email').notNull().unique(),
	emailVerified: bool('email_verified').notNull().default(false),
	image: text('image'),
	role: text('role').$type<Role>().notNull().default('customer'),
	createdAt: createdAt(),
	updatedAt: updatedAt(),
});

export const session = sqliteTable(
	'session',
	{
		id: id(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		token: text('token').notNull().unique(),
		ipAddress: text('ip_address'),
		userAgent: text('user_agent'),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [index('session_user_idx').on(t.userId)],
);

export const account = sqliteTable(
	'account',
	{
		id: id(),
		accountId: text('account_id').notNull(),
		providerId: text('provider_id').notNull(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		accessToken: text('access_token'),
		refreshToken: text('refresh_token'),
		idToken: text('id_token'),
		accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp_ms' }),
		refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp_ms' }),
		scope: text('scope'),
		password: text('password'),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [index('account_user_idx').on(t.userId)],
);

export const verification = sqliteTable(
	'verification',
	{
		id: id(),
		identifier: text('identifier').notNull(),
		value: text('value').notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [index('verification_identifier_idx').on(t.identifier)],
);

export const rateLimit = sqliteTable('rate_limit', {
	id: id(),
	key: text('key').notNull().unique(),
	count: integer('count').notNull(),
	lastRequest: integer('last_request').notNull(),
});

/* ------------------------------------------------------------------ menu */

export const TAGS = ['V', 'GFO'] as const;
export type Tag = (typeof TAGS)[number];

export const categories = sqliteTable('categories', {
	id: id(),
	/** Anchor on the website, e.g. `brekkie` → /menu/#menu-brekkie. */
	slug: text('slug').notNull().unique(),
	title: text('title').notNull(),
	kicker: text('kicker').notNull().default(''),
	/** False for sections the dietary filters should leave alone (e.g. drinks). */
	filterable: bool('filterable').notNull().default(true),
	sortOrder: integer('sort_order').notNull().default(0),
	createdAt: createdAt(),
	updatedAt: updatedAt(),
});

export const menuItems = sqliteTable(
	'menu_items',
	{
		id: id(),
		categoryId: text('category_id')
			.notNull()
			.references(() => categories.id, { onDelete: 'restrict' }),
		name: text('name').notNull(),
		description: text('description'),
		priceCents: integer('price_cents').notNull(),
		/** Shown before the price, e.g. "from". */
		pricePrefix: text('price_prefix'),
		tags: text('tags', { mode: 'json' }).$type<Tag[]>().notNull().default(sql`'[]'`),
		badge: text('badge'),
		/** Public URL of an uploaded photo (Vercel Blob today, R2 later). */
		imageUrl: text('image_url'),
		/** Storage key of the uploaded photo, so it can be deleted when replaced. */
		imageKey: text('image_key'),
		/** One of the website's bundled photos (apps/web/src/data/photos.ts), used when there is no upload. */
		photoKey: text('photo_key'),
		imageFocus: text('image_focus'),
		/** Shown on the website and in the app at all. */
		published: bool('published').notNull().default(true),
		/** In stock today. Unavailable items stay listed but cannot be ordered ("sold out"). */
		available: bool('available').notNull().default(true),
		/** Choices like milk or size, with any extra cost (src/options.ts). */
		options: text('options', { mode: 'json' }).$type<OptionGroup[]>().notNull().default(sql`'[]'`),
		/** Offered in the cart as "Add something?" (drinks, sides). */
		suggest: bool('suggest').notNull().default(false),
		sortOrder: integer('sort_order').notNull().default(0),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [index('menu_items_category_idx').on(t.categoryId, t.sortOrder)],
);

/* ---------------------------------------------------------------- tables */

export const diningTables = sqliteTable('dining_tables', {
	id: id(),
	/** What is printed on the card and shown to staff, e.g. "4" or "Window 2". */
	label: text('label').notNull().unique(),
	seats: integer('seats'),
	/** Unguessable token in the QR code. Regenerate it to invalidate a printed card. */
	token: text('token').notNull().unique(),
	active: bool('active').notNull().default(true),
	sortOrder: integer('sort_order').notNull().default(0),
	createdAt: createdAt(),
	updatedAt: updatedAt(),
});

/* ---------------------------------------------------------------- orders */

export const ORDER_TYPES = ['dine_in', 'pickup'] as const;
export const ORDER_STATUSES = [
	/** Waiting for Stripe. Not shown on the kitchen board. */
	'pending_payment',
	'received',
	'preparing',
	'ready',
	'completed',
	'cancelled',
] as const;
export const PAYMENT_STATUSES = ['unpaid', 'paid', 'refunded'] as const;
/** `reward`: a reward or offer covered the whole order, so there was nothing to pay. */
export const PAYMENT_METHODS = ['stripe', 'counter', 'cash', 'card', 'reward'] as const;
export const ORDER_SOURCES = ['online', 'table', 'staff'] as const;

export type OrderType = (typeof ORDER_TYPES)[number];
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export type OrderSource = (typeof ORDER_SOURCES)[number];

export const orders = sqliteTable(
	'orders',
	{
		/** Random UUID. Also the customer's link to their order, so it must stay unguessable. */
		id: id(),
		/** Daily ticket number, restarting at 1 each day (Melbourne time). */
		number: integer('number').notNull(),
		/** YYYY-MM-DD in the cafe's time zone. */
		serviceDate: text('service_date').notNull(),
		type: text('type', { enum: ORDER_TYPES }).notNull(),
		status: text('status', { enum: ORDER_STATUSES }).notNull(),
		paymentStatus: text('payment_status', { enum: PAYMENT_STATUSES }).notNull().default('unpaid'),
		paymentMethod: text('payment_method', { enum: PAYMENT_METHODS }).notNull(),
		source: text('source', { enum: ORDER_SOURCES }).notNull(),
		tableId: text('table_id').references(() => diningTables.id, { onDelete: 'set null' }),
		/** Snapshot, so history still reads right after a table is renamed or removed. */
		tableLabel: text('table_label'),
		customerName: text('customer_name').notNull(),
		customerPhone: text('customer_phone'),
		customerEmail: text('customer_email'),
		userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
		/**
		 * SHA-256 of the browser's private device cookie at checkout, so a guest can find their orders
		 * again and claim them when they sign up. Only the hash is stored; the cookie is httpOnly.
		 */
		deviceHash: text('device_hash'),
		notes: text('notes'),
		subtotalCents: integer('subtotal_cents').notNull(),
		/** Taken off by an offer code or a reward. `total = subtotal - discount`. */
		discountCents: integer('discount_cents').notNull().default(0),
		/** Snapshot of what the discount was, e.g. "Code WELCOME10" or "Reward: Free coffee". */
		discountLabel: text('discount_label'),
		offerId: text('offer_id').references(() => offers.id, { onDelete: 'set null' }),
		rewardId: text('reward_id').references(() => rewards.id, { onDelete: 'set null' }),
		/** Added by the customer when paying by card. Not part of sales, and earns no points. */
		tipCents: integer('tip_cents').notNull().default(0),
		/** `subtotal - discount + tip`: what the customer pays. */
		totalCents: integer('total_cents').notNull(),
		stripeSessionId: text('stripe_session_id').unique(),
		stripePaymentIntentId: text('stripe_payment_intent_id'),
		/** Staff member who keyed the order in, for staff orders. */
		createdById: text('created_by_id').references(() => user.id, { onDelete: 'set null' }),
		paidAt: integer('paid_at', { mode: 'timestamp_ms' }),
		completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [
		uniqueIndex('orders_day_number_idx').on(t.serviceDate, t.number),
		index('orders_status_idx').on(t.status, t.createdAt),
		index('orders_created_idx').on(t.createdAt),
		index('orders_user_idx').on(t.userId, t.createdAt),
		index('orders_device_idx').on(t.deviceHash, t.createdAt),
	],
);

export const orderItems = sqliteTable(
	'order_items',
	{
		id: id(),
		orderId: text('order_id')
			.notNull()
			.references(() => orders.id, { onDelete: 'cascade' }),
		menuItemId: text('menu_item_id').references(() => menuItems.id, { onDelete: 'set null' }),
		/** Snapshots: the price and name the customer actually ordered at. */
		name: text('name').notNull(),
		unitPriceCents: integer('unit_price_cents').notNull(),
		quantity: integer('quantity').notNull(),
		note: text('note'),
		/** The options picked, as ordered. `unitPriceCents` already includes their cost. */
		options: text('options', { mode: 'json' }).$type<ChosenOption[]>(),
		lineTotalCents: integer('line_total_cents').notNull(),
	},
	(t) => [index('order_items_order_idx').on(t.orderId)],
);

/* -------------------------------------------------------- offers & rewards */

export const DISCOUNT_KINDS = ['percent', 'amount'] as const;
export type DiscountKind = (typeof DISCOUNT_KINDS)[number];

/**
 * Promo codes. The use cap is enforced by the database itself (CHECK on `uses`), so two orders
 * racing for the last use can never both get it.
 */
export const offers = sqliteTable(
	'offers',
	{
		id: id(),
		/** What the customer types. Stored upper-cased. */
		code: text('code').notNull().unique(),
		/** Customer-facing description, e.g. "10% off your first order". */
		name: text('name').notNull(),
		kind: text('kind', { enum: DISCOUNT_KINDS }).notNull(),
		/** Percent (1–100) for `percent`, cents for `amount`. */
		value: integer('value').notNull(),
		minSpendCents: integer('min_spend_cents').notNull().default(0),
		startsAt: integer('starts_at', { mode: 'timestamp_ms' }),
		endsAt: integer('ends_at', { mode: 'timestamp_ms' }),
		/** Total uses allowed across everyone. Null = no cap. */
		maxUses: integer('max_uses'),
		uses: integer('uses').notNull().default(0),
		/** Signed-in customers only, once each. */
		oncePerCustomer: bool('once_per_customer').notNull().default(false),
		active: bool('active').notNull().default(true),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [check('offers_uses_cap', sql`${t.maxUses} IS NULL OR ${t.uses} <= ${t.maxUses}`), check('offers_uses_min', sql`${t.uses} >= 0`)],
);

/** One row per order that used an offer. Unique per (offer, customer), which enforces "once each". */
export const offerRedemptions = sqliteTable(
	'offer_redemptions',
	{
		id: id(),
		offerId: text('offer_id')
			.notNull()
			.references(() => offers.id, { onDelete: 'cascade' }),
		orderId: text('order_id')
			.notNull()
			.references(() => orders.id, { onDelete: 'cascade' }),
		/** Set only for once-per-customer offers. */
		userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
		createdAt: createdAt(),
	},
	(t) => [uniqueIndex('offer_redemptions_order_idx').on(t.orderId), uniqueIndex('offer_redemptions_once_idx').on(t.offerId, t.userId)],
);

export const REWARD_KINDS = ['amount', 'item'] as const;
export type RewardKind = (typeof REWARD_KINDS)[number];

/** What points can be spent on. */
export const rewards = sqliteTable('rewards', {
	id: id(),
	name: text('name').notNull(),
	description: text('description'),
	pointsCost: integer('points_cost').notNull(),
	/** `amount`: dollars off. `item`: one of `menuItemId` free (it must be in the order). */
	kind: text('kind', { enum: REWARD_KINDS }).notNull(),
	amountCents: integer('amount_cents'),
	menuItemId: text('menu_item_id').references(() => menuItems.id, { onDelete: 'set null' }),
	active: bool('active').notNull().default(true),
	sortOrder: integer('sort_order').notNull().default(0),
	createdAt: createdAt(),
	updatedAt: updatedAt(),
});

export const POINT_REASONS = ['earn', 'redeem', 'return', 'reverse', 'signup', 'adjust'] as const;
export type PointReason = (typeof POINT_REASONS)[number];

/**
 * Every change to a customer's points. The balance is the sum, so it can't drift from the history.
 * - One row per (order, reason): earning, spending, giving back or taking back for an order each
 *   happen at most once, however many times a webhook or a page retries.
 * - A trigger (migration 0003) refuses a `redeem` or `adjust` that would take the balance below
 *   zero, inside the same atomic batch as the order, so points can never be spent twice.
 */
export const pointsLedger = sqliteTable(
	'points_ledger',
	{
		id: id(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		delta: integer('delta').notNull(),
		reason: text('reason', { enum: POINT_REASONS }).notNull(),
		orderId: text('order_id').references(() => orders.id, { onDelete: 'set null' }),
		note: text('note'),
		actorId: text('actor_id'),
		createdAt: createdAt(),
	},
	(t) => [
		index('points_user_idx').on(t.userId, t.createdAt),
		uniqueIndex('points_order_reason_idx').on(t.orderId, t.reason),
		uniqueIndex('points_signup_idx')
			.on(t.userId)
			.where(sql`reason = 'signup'`),
	],
);

/** Atomic counters (daily order numbers). `INSERT … ON CONFLICT DO UPDATE … RETURNING` is one statement on both drivers. */
export const counters = sqliteTable('counters', {
	key: text('key').primaryKey(),
	value: integer('value').notNull(),
});

/** Stripe webhook events already handled, so a redelivered event is a no-op. */
export const stripeEvents = sqliteTable('stripe_events', {
	id: text('id').primaryKey(),
	type: text('type').notNull(),
	createdAt: createdAt(),
});

/* ------------------------------------------------------------ newsletter */

export const SUBSCRIBER_STATUSES = ['pending', 'subscribed', 'unsubscribed'] as const;
export const SUBSCRIBER_SOURCES = ['website', 'checkout', 'signup', 'account', 'admin'] as const;
export type SubscriberStatus = (typeof SUBSCRIBER_STATUSES)[number];
export type SubscriberSource = (typeof SUBSCRIBER_SOURCES)[number];

export const subscribers = sqliteTable(
	'subscribers',
	{
		id: id(),
		/** Always stored lower-cased and trimmed. */
		email: text('email').notNull().unique(),
		name: text('name'),
		/** `pending` until the address is confirmed (double opt-in). Only `subscribed` receives campaigns. */
		status: text('status', { enum: SUBSCRIBER_STATUSES }).notNull().default('pending'),
		source: text('source', { enum: SUBSCRIBER_SOURCES }).notNull(),
		/** Secret in confirm and unsubscribe links. */
		token: text('token').notNull().unique(),
		userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
		confirmedAt: integer('confirmed_at', { mode: 'timestamp_ms' }),
		unsubscribedAt: integer('unsubscribed_at', { mode: 'timestamp_ms' }),
		/** When the last confirmation email went out, to stop repeat sends to one address. */
		confirmSentAt: integer('confirm_sent_at', { mode: 'timestamp_ms' }),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(t) => [index('subscribers_status_idx').on(t.status, t.id)],
);

export const CAMPAIGN_STATUSES = ['draft', 'sending', 'sent'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const campaigns = sqliteTable('campaigns', {
	id: id(),
	subject: text('subject').notNull(),
	/** Inbox preview line. */
	preheader: text('preheader'),
	/** Plain text. Blank lines make paragraphs; a line that is just a URL becomes a button. */
	body: text('body').notNull(),
	status: text('status', { enum: CAMPAIGN_STATUSES }).notNull().default('draft'),
	recipientCount: integer('recipient_count').notNull().default(0),
	sentCount: integer('sent_count').notNull().default(0),
	failedCount: integer('failed_count').notNull().default(0),
	/** Last subscriber id sent to, so an interrupted send resumes where it stopped. */
	cursor: text('cursor'),
	createdById: text('created_by_id').references(() => user.id, { onDelete: 'set null' }),
	sentAt: integer('sent_at', { mode: 'timestamp_ms' }),
	createdAt: createdAt(),
	updatedAt: updatedAt(),
});

/* ------------------------------------------------------ settings & audit */

export const settings = sqliteTable('settings', {
	key: text('key').primaryKey(),
	value: text('value', { mode: 'json' }).notNull(),
	updatedAt: updatedAt(),
});

/** Who changed what. Written for every admin action that changes menu, prices, tables, staff or orders. */
export const auditLog = sqliteTable(
	'audit_log',
	{
		id: id(),
		actorId: text('actor_id'),
		actorEmail: text('actor_email'),
		action: text('action').notNull(),
		entity: text('entity').notNull(),
		entityId: text('entity_id'),
		detail: text('detail', { mode: 'json' }),
		createdAt: createdAt(),
	},
	(t) => [index('audit_created_idx').on(t.createdAt), index('audit_entity_idx').on(t.entity, t.entityId, t.createdAt)],
);

/** Fixed-window rate limits for public endpoints (checkout, newsletter sign-up). */
export const throttles = sqliteTable('throttles', {
	key: text('key').primaryKey(),
	count: integer('count').notNull(),
	resetAt: integer('reset_at').notNull(),
});

export type Category = typeof categories.$inferSelect;
export type MenuItem = typeof menuItems.$inferSelect;
export type DiningTable = typeof diningTables.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type OrderItem = typeof orderItems.$inferSelect;
export type Subscriber = typeof subscribers.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type User = typeof user.$inferSelect;
export type Offer = typeof offers.$inferSelect;
export type Reward = typeof rewards.$inferSelect;
export type PointsEntry = typeof pointsLedger.$inferSelect;

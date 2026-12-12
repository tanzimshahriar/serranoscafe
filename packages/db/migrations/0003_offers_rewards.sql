CREATE TABLE `offer_redemptions` (
	`id` text PRIMARY KEY NOT NULL,
	`offer_id` text NOT NULL,
	`order_id` text NOT NULL,
	`user_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`offer_id`) REFERENCES `offers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `offer_redemptions_order_idx` ON `offer_redemptions` (`order_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `offer_redemptions_once_idx` ON `offer_redemptions` (`offer_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `offers` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`value` integer NOT NULL,
	`min_spend_cents` integer DEFAULT 0 NOT NULL,
	`starts_at` integer,
	`ends_at` integer,
	`max_uses` integer,
	`uses` integer DEFAULT 0 NOT NULL,
	`once_per_customer` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "offers_uses_cap" CHECK("offers"."max_uses" IS NULL OR "offers"."uses" <= "offers"."max_uses"),
	CONSTRAINT "offers_uses_min" CHECK("offers"."uses" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `offers_code_unique` ON `offers` (`code`);--> statement-breakpoint
CREATE TABLE `points_ledger` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`delta` integer NOT NULL,
	`reason` text NOT NULL,
	`order_id` text,
	`note` text,
	`actor_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `points_user_idx` ON `points_ledger` (`user_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `points_order_reason_idx` ON `points_ledger` (`order_id`,`reason`);--> statement-breakpoint
CREATE UNIQUE INDEX `points_signup_idx` ON `points_ledger` (`user_id`) WHERE reason = 'signup';--> statement-breakpoint
CREATE TABLE `rewards` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`points_cost` integer NOT NULL,
	`kind` text NOT NULL,
	`amount_cents` integer,
	`menu_item_id` text,
	`active` integer DEFAULT true NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`menu_item_id`) REFERENCES `menu_items`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
ALTER TABLE `orders` ADD `discount_cents` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `orders` ADD `discount_label` text;--> statement-breakpoint
ALTER TABLE `orders` ADD `offer_id` text REFERENCES offers(id);--> statement-breakpoint
ALTER TABLE `orders` ADD `reward_id` text REFERENCES rewards(id);--> statement-breakpoint
-- Points can never be overspent: a redeem (or a manual deduction) that would take the balance
-- below zero aborts, and so does the batch it is part of (the whole order). Hand-written: drizzle-kit
-- doesn't manage triggers, so it leaves this alone. Standard SQLite: runs on Turso and D1.
CREATE TRIGGER `points_no_overdraw` BEFORE INSERT ON `points_ledger`
WHEN NEW.`delta` < 0 AND NEW.`reason` IN ('redeem', 'adjust')
	AND (SELECT COALESCE(SUM(`delta`), 0) FROM `points_ledger` WHERE `user_id` = NEW.`user_id`) + NEW.`delta` < 0
BEGIN
	SELECT RAISE(ABORT, 'points_insufficient');
END;

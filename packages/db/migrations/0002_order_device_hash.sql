ALTER TABLE `orders` ADD `device_hash` text;--> statement-breakpoint
CREATE INDEX `orders_device_idx` ON `orders` (`device_hash`,`created_at`);
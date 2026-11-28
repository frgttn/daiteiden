ALTER TABLE `subscriber` ADD `city` text;--> statement-breakpoint
ALTER TABLE `subscriber` ADD `street` text;--> statement-breakpoint
ALTER TABLE `subscriber` ADD `house` text;--> statement-breakpoint
ALTER TABLE `subscriber` ADD `groups` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `subscriber` ADD `outage` text;
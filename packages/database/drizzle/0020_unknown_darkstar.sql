CREATE TABLE `persona_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`version` integer NOT NULL,
	`content` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `persona_versions_agent_version_uq` ON `persona_versions` (`agent_id`,`version`);--> statement-breakpoint
CREATE INDEX `persona_versions_agent_created_idx` ON `persona_versions` (`agent_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `agents` ADD `persona_version` integer DEFAULT 0 NOT NULL;
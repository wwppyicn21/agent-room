CREATE TABLE `task_briefs` (
	`task_id` text PRIMARY KEY NOT NULL,
	`goal` text NOT NULL,
	`context` text,
	`acceptance` text,
	`constraints` text,
	`updated_by_user_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`updated_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `task_findings` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`kind` text DEFAULT 'finding' NOT NULL,
	`summary` text NOT NULL,
	`detail` text,
	`uri` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_findings_task_idx` ON `task_findings` (`task_id`,`created_at`,`id`);--> statement-breakpoint
ALTER TABLE `tasks` ADD `max_tokens` integer;
CREATE TABLE `proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`group_id` text NOT NULL,
	`source_message_id` text NOT NULL,
	`proposed_by_agent_id` text NOT NULL,
	`type` text NOT NULL,
	`title` text,
	`goal` text NOT NULL,
	`suggested_agents` text DEFAULT '[]' NOT NULL,
	`acceptance_criteria` text DEFAULT '[]' NOT NULL,
	`expected_output` text,
	`estimated_complexity` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`decided_by_user_id` text,
	`decided_at` integer,
	`task_id` text,
	`thread_id` text,
	`reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`proposed_by_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`decided_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `proposals_agent_source_uq` ON `proposals` (`proposed_by_agent_id`,`source_message_id`,`type`);--> statement-breakpoint
CREATE INDEX `proposals_group_created_idx` ON `proposals` (`group_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `proposals_group_status_idx` ON `proposals` (`group_id`,`status`);--> statement-breakpoint
CREATE INDEX `proposals_task_idx` ON `proposals` (`task_id`);
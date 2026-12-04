CREATE TABLE `agent_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`delivery_id` text,
	`agent_id` text NOT NULL,
	`group_id` text NOT NULL,
	`message_id` text,
	`root_message_id` text,
	`task_id` text,
	`session_id` text,
	`model` text,
	`prompt_tokens` integer NOT NULL,
	`completion_tokens` integer NOT NULL,
	`total_tokens` integer NOT NULL,
	`cached_tokens` integer DEFAULT 0 NOT NULL,
	`estimated` integer DEFAULT true NOT NULL,
	`source` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`delivery_id`) REFERENCES `agent_deliveries`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`root_message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_usage_delivery_uq` ON `agent_usage` (`delivery_id`);--> statement-breakpoint
CREATE INDEX `agent_usage_group_created_idx` ON `agent_usage` (`group_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `agent_usage_agent_created_idx` ON `agent_usage` (`agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `agent_usage_root_idx` ON `agent_usage` (`root_message_id`);
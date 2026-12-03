CREATE TABLE `agent_bindings` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`group_id` text NOT NULL,
	`session_ref` text NOT NULL,
	`delivery_mode` text NOT NULL,
	`independent_session` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_bindings_agent_group_uq` ON `agent_bindings` (`agent_id`,`group_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_bindings_agent_session_uq` ON `agent_bindings` (`agent_id`,`session_ref`);--> statement-breakpoint
CREATE INDEX `agent_bindings_group_idx` ON `agent_bindings` (`group_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `agent_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`group_id` text NOT NULL,
	`message_id` text NOT NULL,
	`decision` text NOT NULL,
	`reason_code` text NOT NULL,
	`reason` text,
	`wake_after` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_decisions_message_uq` ON `agent_decisions` (`agent_id`,`message_id`);--> statement-breakpoint
CREATE INDEX `agent_decisions_group_idx` ON `agent_decisions` (`group_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `agent_deliveries` ADD `delivery_mode` text;--> statement-breakpoint
ALTER TABLE `agent_deliveries` ADD `evidence` text DEFAULT 'submitted' NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_deliveries` ADD `evidence_at` integer;--> statement-breakpoint
ALTER TABLE `agents` ADD `adapter_capabilities` text DEFAULT '{}' NOT NULL;
ALTER TABLE `agent_decisions` ADD `root_message_id` text REFERENCES messages(id);--> statement-breakpoint
ALTER TABLE `agent_decisions` ADD `wake_on` text;--> statement-breakpoint
ALTER TABLE `agent_decisions` ADD `consumed_at` integer;--> statement-breakpoint
ALTER TABLE `agent_decisions` ADD `expired_at` integer;--> statement-breakpoint
CREATE INDEX `agent_decisions_defer_idx` ON `agent_decisions` (`agent_id`,`group_id`,`root_message_id`,`decision`);
ALTER TABLE `task_findings` ADD `idempotency_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `task_findings_idem_uq` ON `task_findings` (`task_id`,`idempotency_key`);
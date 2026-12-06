ALTER TABLE `skill_versions` ADD `metadata_known` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `skill_versions` SET `name` = '', `tags` = '[]' WHERE `metadata_known` = 0;

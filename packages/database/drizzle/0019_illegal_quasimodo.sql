ALTER TABLE `skill_versions` ADD `name` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `skill_versions` ADD `tags` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
UPDATE `skill_versions`
SET `name` = COALESCE((SELECT `name` FROM `skills` WHERE `skills`.`id` = `skill_versions`.`skill_id`), ''),
    `tags` = COALESCE((SELECT `tags` FROM `skills` WHERE `skills`.`id` = `skill_versions`.`skill_id`), '[]');

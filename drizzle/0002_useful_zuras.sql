CREATE INDEX `comments_project_author` ON `comments` (`project_id`,`author`);--> statement-breakpoint
CREATE INDEX `prs_project_created` ON `prs` (`project_id`,`created_at`);
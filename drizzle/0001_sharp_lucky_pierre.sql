PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_comments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`github_id` integer NOT NULL,
	`project_id` integer NOT NULL,
	`pr_id` integer NOT NULL,
	`type` text NOT NULL,
	`author` text,
	`author_type` text,
	`body` text,
	`created_at` text,
	`updated_at` text,
	`path` text,
	`line` integer,
	`diff_hunk` text,
	`in_reply_to_id` integer,
	`review_state` text,
	`is_resolved` integer,
	`html_url` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`pr_id`) REFERENCES `prs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_comments`("id", "github_id", "project_id", "pr_id", "type", "author", "author_type", "body", "created_at", "updated_at", "path", "line", "diff_hunk", "in_reply_to_id", "review_state", "is_resolved", "html_url") SELECT "id", "id", "project_id", "pr_id", "type", "author", "author_type", "body", "created_at", "updated_at", "path", "line", "diff_hunk", "in_reply_to_id", "review_state", "is_resolved", "html_url" FROM `comments`;--> statement-breakpoint
DROP TABLE `comments`;--> statement-breakpoint
ALTER TABLE `__new_comments` RENAME TO `comments`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `comments_project_type_github` ON `comments` (`project_id`,`type`,`github_id`);--> statement-breakpoint
CREATE INDEX `comments_pr` ON `comments` (`pr_id`);--> statement-breakpoint
CREATE INDEX `comments_project_created` ON `comments` (`project_id`,`created_at`);
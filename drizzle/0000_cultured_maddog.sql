CREATE TABLE `comment_analysis` (
	`comment_id` integer PRIMARY KEY NOT NULL,
	`project_id` integer NOT NULL,
	`is_substantive` integer,
	`noise_rule` text,
	`category` text,
	`secondary_category` text,
	`severity` text,
	`is_actionable` integer,
	`is_ai_generated` integer,
	`cluster_id` integer,
	`summary` text,
	`confidence` real,
	`model` text,
	`prompt_version` text,
	`analyzed_at` text,
	FOREIGN KEY (`comment_id`) REFERENCES `comments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `analysis_project_category` ON `comment_analysis` (`project_id`,`category`);--> statement-breakpoint
CREATE INDEX `analysis_cluster` ON `comment_analysis` (`cluster_id`);--> statement-breakpoint
CREATE TABLE `comments` (
	`id` integer PRIMARY KEY NOT NULL,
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
CREATE INDEX `comments_pr` ON `comments` (`pr_id`);--> statement-breakpoint
CREATE INDEX `comments_project_created` ON `comments` (`project_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `job_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`level` text NOT NULL,
	`message` text NOT NULL,
	`at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `job_logs_job` ON `job_logs` (`job_id`,`id`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer,
	`type` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`progress_current` integer DEFAULT 0 NOT NULL,
	`progress_total` integer DEFAULT 0 NOT NULL,
	`payload` text,
	`checkpoint` text,
	`paused_until` text,
	`stop_requested` text,
	`heartbeat_at` text,
	`summary` text,
	`error` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`started_at` text,
	`finished_at` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `jobs_status` ON `jobs` (`status`);--> statement-breakpoint
CREATE INDEX `jobs_project` ON `jobs` (`project_id`);--> statement-breakpoint
CREATE TABLE `manual_labels` (
	`comment_id` integer PRIMARY KEY NOT NULL,
	`project_id` integer NOT NULL,
	`category` text,
	`labeled_at` text,
	FOREIGN KEY (`comment_id`) REFERENCES `comments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`repo_url` text NOT NULL,
	`owner` text,
	`name` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`auth_mode` text DEFAULT 'anonymous' NOT NULL,
	`is_enriched` integer DEFAULT 0 NOT NULL,
	`pipeline_state` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `projects_repo_url_unique` ON `projects` (`repo_url`);--> statement-breakpoint
CREATE TABLE `prs` (
	`id` integer PRIMARY KEY NOT NULL,
	`project_id` integer NOT NULL,
	`number` integer NOT NULL,
	`title` text,
	`author` text,
	`author_type` text,
	`state` text,
	`created_at` text,
	`merged_at` text,
	`closed_at` text,
	`first_review_at` text,
	`additions` integer,
	`deletions` integer,
	`changed_files` integer,
	`base_branch` text,
	`labels` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `prs_project_number` ON `prs` (`project_id`,`number`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text,
	`is_secret` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sync_state` (
	`project_id` integer PRIMARY KEY NOT NULL,
	`last_synced_at` text,
	`etags` text,
	`import_cursor` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `taxonomy` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer,
	`name` text NOT NULL,
	`description` text,
	`is_locked` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `taxonomy_project_name` ON `taxonomy` (`project_id`,`name`);
CREATE TABLE `llm_calls` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer,
	`purpose` text NOT NULL,
	`model` text NOT NULL,
	`prompt_version` text,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `llm_calls_project` ON `llm_calls` (`project_id`);--> statement-breakpoint
CREATE TABLE `taxonomy_samples` (
	`taxonomy_id` integer NOT NULL,
	`comment_id` integer NOT NULL,
	`project_id` integer NOT NULL,
	`confidence` real,
	PRIMARY KEY(`taxonomy_id`, `comment_id`),
	FOREIGN KEY (`taxonomy_id`) REFERENCES `taxonomy`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`comment_id`) REFERENCES `comments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `taxonomy_samples_comment` ON `taxonomy_samples` (`comment_id`);--> statement-breakpoint
ALTER TABLE `taxonomy` ADD `is_system` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `taxonomy` ADD `position` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `taxonomy` ADD `source` text DEFAULT 'user' NOT NULL;
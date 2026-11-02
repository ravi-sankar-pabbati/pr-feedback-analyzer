CREATE TABLE `skill_ratings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`slug` text NOT NULL,
	`reviewer` text NOT NULL,
	`rating` text NOT NULL,
	`notes` text,
	`rated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `skill_ratings_unique` ON `skill_ratings` (`project_id`,`slug`,`reviewer`);--> statement-breakpoint
CREATE TABLE `validation_samples` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`kind` text NOT NULL,
	`batch` integer NOT NULL,
	`comment_id` integer NOT NULL,
	`model_value` text NOT NULL,
	`human_value` text,
	`skipped` integer DEFAULT 0 NOT NULL,
	`sampled_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`labeled_at` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`comment_id`) REFERENCES `comments`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `validation_unique` ON `validation_samples` (`project_id`,`kind`,`batch`,`comment_id`);--> statement-breakpoint
CREATE INDEX `validation_batch` ON `validation_samples` (`project_id`,`kind`,`batch`);
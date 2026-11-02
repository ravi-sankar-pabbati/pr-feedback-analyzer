-- Full-text search over comment bodies (external-content FTS5 table kept in sync by triggers).
CREATE VIRTUAL TABLE `comments_fts` USING fts5(body, content='comments', content_rowid='id');--> statement-breakpoint
INSERT INTO `comments_fts`(`comments_fts`) VALUES ('rebuild');--> statement-breakpoint
CREATE TRIGGER `comments_fts_ai` AFTER INSERT ON `comments` BEGIN
  INSERT INTO `comments_fts`(rowid, body) VALUES (new.id, new.body);
END;--> statement-breakpoint
CREATE TRIGGER `comments_fts_ad` AFTER DELETE ON `comments` BEGIN
  INSERT INTO `comments_fts`(`comments_fts`, rowid, body) VALUES ('delete', old.id, old.body);
END;--> statement-breakpoint
CREATE TRIGGER `comments_fts_au` AFTER UPDATE OF body ON `comments` BEGIN
  INSERT INTO `comments_fts`(`comments_fts`, rowid, body) VALUES ('delete', old.id, old.body);
  INSERT INTO `comments_fts`(rowid, body) VALUES (new.id, new.body);
END;

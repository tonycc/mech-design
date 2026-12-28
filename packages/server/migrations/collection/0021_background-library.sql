-- 记录写入时就生效，不再有“写了没有发布”的
DELETE FROM "background_problems" WHERE "kind" = 'publish';--> statement-breakpoint
ALTER TABLE "background_problems" DROP CONSTRAINT "background_kind_valid";--> statement-breakpoint
ALTER TABLE "background_problems" ADD CONSTRAINT "background_kind_valid" CHECK ("background_problems"."kind" in ('references', 'retry', 'schedule', 'library', 'knowledge', 'backup', 'backup_disk'));
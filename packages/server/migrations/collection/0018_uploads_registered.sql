ALTER TABLE "background_problems" DROP CONSTRAINT "background_kind_valid";--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "registered" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "background_problems" ADD CONSTRAINT "background_kind_valid" CHECK ("background_problems"."kind" in ('references', 'retry', 'schedule', 'publish', 'knowledge'));
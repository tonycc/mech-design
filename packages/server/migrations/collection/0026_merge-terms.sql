CREATE TABLE "scanned_terms" (
	"domain_id" text NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "scanned_terms_domain_id_name_pk" PRIMARY KEY("domain_id","name")
);
--> statement-breakpoint
CREATE TABLE "term_verdicts" (
	"domain_id" text NOT NULL,
	"a" text NOT NULL,
	"b" text NOT NULL,
	"verdict" text NOT NULL,
	"reason" text NOT NULL,
	"families" jsonb NOT NULL,
	CONSTRAINT "term_verdicts_domain_id_a_b_pk" PRIMARY KEY("domain_id","a","b"),
	CONSTRAINT "term_verdict_valid" CHECK ("term_verdicts"."verdict" in ('same', 'different', 'unsure'))
);
--> statement-breakpoint
ALTER TABLE "background_problems" DROP CONSTRAINT "background_kind_valid";--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_kind_valid";--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_step_valid";--> statement-breakpoint
ALTER TABLE "job_logs" DROP CONSTRAINT "job_log_step_valid";--> statement-breakpoint
ALTER TABLE "model_steps" DROP CONSTRAINT "model_step_valid";--> statement-breakpoint
ALTER TABLE "record_changes" DROP CONSTRAINT "record_change_kind_valid";--> statement-breakpoint
ALTER TABLE "background_problems" ADD CONSTRAINT "background_kind_valid" CHECK ("background_problems"."kind" in ('references', 'retry', 'schedule', 'library', 'knowledge', 'terms', 'backup', 'backup_disk'));--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_kind_valid" CHECK ("ingest_jobs"."kind" in ('fetch', 'upload', 'document', 'retry', 'status', 'members', 'split', 'label', 'knowledge', 'pdf', 'merge'));--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_step_valid" CHECK ("ingest_jobs"."step" in ('check', 'fetch', 'place', 'publish', 'pdf', 'split', 'publish_split', 'extract', 'scan', 'conclusions', 'review', 'terms', 'knowledge', 'compare', 'merge'));--> statement-breakpoint
ALTER TABLE "job_logs" ADD CONSTRAINT "job_log_step_valid" CHECK ("job_logs"."step" in ('check', 'fetch', 'place', 'publish', 'pdf', 'split', 'publish_split', 'extract', 'scan', 'conclusions', 'review', 'terms', 'knowledge', 'compare', 'merge'));--> statement-breakpoint
ALTER TABLE "model_steps" ADD CONSTRAINT "model_step_valid" CHECK ("model_steps"."step" in ('split', 'review', 'slots', 'part_merge', 'part_review', 'knowledge', 'knowledge_review', 'scan', 'conclusions', 'terms'));--> statement-breakpoint
ALTER TABLE "record_changes" ADD CONSTRAINT "record_change_kind_valid" CHECK ("record_changes"."kind" in ('correction', 'approval', 'term', 'term_split', 'coverage', 'register', 'restore'));--> statement-breakpoint
-- 归并和复核零件名称沿用拆解和复核的模型，不用再设一次
INSERT INTO "model_steps" ("step", "model_id") SELECT CASE "step" WHEN 'split' THEN 'part_merge' ELSE 'part_review' END, "model_id" FROM "model_steps" WHERE "step" IN ('split', 'review') ON CONFLICT DO NOTHING;

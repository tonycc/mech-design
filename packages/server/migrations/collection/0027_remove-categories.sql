-- 随知识一起清空；数据源、定期任务的设置和大模型设置保留，只删去“标注部位”选用的模型
TRUNCATE "fetch_attempts", "job_logs", "raw_files", "patent_pdfs", "pending_fetches", "legal_status_checks", "document_conclusions", "document_pages", "extracted_conclusions", "knowledge_extractions", "uploaded_files", "ingest_jobs", "review_items", "record_changes", "releases", "term_verdicts", "scanned_terms", "background_problems";--> statement-breakpoint
DELETE FROM "model_steps" WHERE "step" = 'slots';--> statement-breakpoint
ALTER TABLE "label_failures" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "records_commits" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "unplaced_families" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "label_failures" CASCADE;--> statement-breakpoint
DROP TABLE "records_commits" CASCADE;--> statement-breakpoint
DROP TABLE "unplaced_families" CASCADE;--> statement-breakpoint
ALTER TABLE "background_problems" DROP CONSTRAINT "background_kind_valid";--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_kind_valid";--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_state_valid";--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_step_valid";--> statement-breakpoint
ALTER TABLE "job_logs" DROP CONSTRAINT "job_log_step_valid";--> statement-breakpoint
ALTER TABLE "model_steps" DROP CONSTRAINT "model_step_valid";--> statement-breakpoint
ALTER TABLE "record_changes" DROP CONSTRAINT "record_change_kind_valid";--> statement-breakpoint
ALTER TABLE "review_items" DROP CONSTRAINT "review_action_valid";--> statement-breakpoint
DROP INDEX "uploaded_files_domain";--> statement-breakpoint
ALTER TABLE "scanned_terms" DROP CONSTRAINT "scanned_terms_domain_id_name_pk";--> statement-breakpoint
ALTER TABLE "term_verdicts" DROP CONSTRAINT "term_verdicts_domain_id_a_b_pk";--> statement-breakpoint
ALTER TABLE "term_verdicts" ADD CONSTRAINT "term_verdicts_a_b_pk" PRIMARY KEY("a","b");--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD COLUMN "upload_id" integer;--> statement-breakpoint
ALTER TABLE "scanned_terms" ADD COLUMN "id" text PRIMARY KEY NOT NULL;--> statement-breakpoint
ALTER TABLE "term_verdicts" ADD COLUMN "a_name" text NOT NULL;--> statement-breakpoint
ALTER TABLE "term_verdicts" ADD COLUMN "b_name" text NOT NULL;--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP COLUMN "place";--> statement-breakpoint
ALTER TABLE "scanned_terms" DROP COLUMN "domain_id";--> statement-breakpoint
ALTER TABLE "term_verdicts" DROP COLUMN "domain_id";--> statement-breakpoint
ALTER TABLE "uploaded_files" DROP COLUMN "domain_id";--> statement-breakpoint
ALTER TABLE "background_problems" ADD CONSTRAINT "background_kind_valid" CHECK ("background_problems"."kind" in ('references', 'retry', 'schedule', 'library', 'knowledge', 'terms', 'summaries', 'backup', 'backup_disk'));--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_kind_valid" CHECK ("ingest_jobs"."kind" in ('fetch', 'upload', 'document', 'retry', 'status', 'members', 'split', 'summary', 'knowledge', 'pdf', 'merge'));--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_state_valid" CHECK ("ingest_jobs"."state" in ('queued', 'running', 'done', 'failed', 'closed'));--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_step_valid" CHECK ("ingest_jobs"."step" in ('check', 'fetch', 'publish', 'pdf', 'split', 'publish_split', 'extract', 'scan', 'conclusions', 'review', 'terms', 'knowledge', 'compare', 'merge', 'summary'));--> statement-breakpoint
ALTER TABLE "job_logs" ADD CONSTRAINT "job_log_step_valid" CHECK ("job_logs"."step" in ('check', 'fetch', 'publish', 'pdf', 'split', 'publish_split', 'extract', 'scan', 'conclusions', 'review', 'terms', 'knowledge', 'compare', 'merge', 'summary'));--> statement-breakpoint
ALTER TABLE "model_steps" ADD CONSTRAINT "model_step_valid" CHECK ("model_steps"."step" in ('split', 'review', 'summary', 'summary_review', 'part_merge', 'part_review', 'knowledge', 'knowledge_review', 'scan', 'conclusions', 'terms'));--> statement-breakpoint
ALTER TABLE "record_changes" ADD CONSTRAINT "record_change_kind_valid" CHECK ("record_changes"."kind" in ('correction', 'approval', 'term', 'term_split', 'register', 'restore'));--> statement-breakpoint
ALTER TABLE "review_items" ADD CONSTRAINT "review_action_valid" CHECK ("review_items"."action" in ('reviewed', 'returned', 'resplit', 'refetch', 'kinds', 'edited', 'dropped'));--> statement-breakpoint
-- 写摘要和复核摘要沿用拆解和复核的模型，不用再设一次
INSERT INTO "model_steps" ("step", "model_id") SELECT CASE "step" WHEN 'split' THEN 'summary' ELSE 'summary_review' END, "model_id" FROM "model_steps" WHERE "step" IN ('split', 'review') ON CONFLICT DO NOTHING;

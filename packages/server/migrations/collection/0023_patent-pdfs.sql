CREATE TABLE "patent_pdfs" (
	"publication" text PRIMARY KEY NOT NULL,
	"path" text,
	"sha256" text,
	"url" text,
	"problem" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"unreachable" boolean DEFAULT false NOT NULL,
	"next_try_at" timestamp with time zone,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "patent_pdf_saved_or_not" CHECK (("patent_pdfs"."path" is null) = ("patent_pdfs"."sha256" is null) and not ("patent_pdfs"."path" is not null and "patent_pdfs"."problem" is not null))
);
--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_kind_valid";--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_step_valid";--> statement-breakpoint
ALTER TABLE "job_logs" DROP CONSTRAINT "job_log_step_valid";--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_kind_valid" CHECK ("ingest_jobs"."kind" in ('fetch', 'upload', 'document', 'retry', 'status', 'members', 'split', 'label', 'knowledge', 'pdf'));--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_step_valid" CHECK ("ingest_jobs"."step" in ('check', 'fetch', 'place', 'publish', 'pdf', 'split', 'publish_split', 'extract', 'scan', 'conclusions', 'review', 'terms', 'knowledge', 'compare'));--> statement-breakpoint
ALTER TABLE "job_logs" ADD CONSTRAINT "job_log_step_valid" CHECK ("job_logs"."step" in ('check', 'fetch', 'place', 'publish', 'pdf', 'split', 'publish_split', 'extract', 'scan', 'conclusions', 'review', 'terms', 'knowledge', 'compare'));
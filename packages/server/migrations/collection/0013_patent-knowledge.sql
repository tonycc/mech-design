CREATE TABLE "extracted_conclusions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "extracted_conclusions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"family_id" text NOT NULL,
	"term" text,
	"batch" integer NOT NULL,
	"record" jsonb NOT NULL,
	"quotes" jsonb NOT NULL,
	"language" text,
	"reason" text,
	"attempts" integer NOT NULL,
	"objection" text,
	"reviewed" boolean DEFAULT false NOT NULL,
	"same_model" boolean DEFAULT false NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"basis" text NOT NULL,
	"record_id" text,
	"written_hash" text,
	"same_as" text,
	"review_item_id" integer,
	"settled" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_extractions" (
	"family_id" text PRIMARY KEY NOT NULL,
	"doc_id" text,
	"done" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"gaps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tries" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"compared" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tried" text
);
--> statement-breakpoint
ALTER TABLE "background_problems" DROP CONSTRAINT "background_kind_valid";--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_kind_valid";--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_step_valid";--> statement-breakpoint
ALTER TABLE "job_logs" DROP CONSTRAINT "job_log_step_valid";--> statement-breakpoint
ALTER TABLE "extracted_conclusions" ADD CONSTRAINT "extracted_conclusions_family_id_knowledge_extractions_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."knowledge_extractions"("family_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extracted_conclusions" ADD CONSTRAINT "extracted_conclusions_review_item_id_review_items_id_fk" FOREIGN KEY ("review_item_id") REFERENCES "public"."review_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "extracted_conclusions_family" ON "extracted_conclusions" USING btree ("family_id");--> statement-breakpoint
ALTER TABLE "background_problems" ADD CONSTRAINT "background_kind_valid" CHECK ("background_problems"."kind" in ('retry', 'schedule', 'publish', 'knowledge'));--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_kind_valid" CHECK ("ingest_jobs"."kind" in ('fetch', 'upload', 'document', 'retry', 'status', 'members', 'split', 'knowledge'));--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_step_valid" CHECK ("ingest_jobs"."step" in ('check', 'fetch', 'place', 'publish', 'split', 'publish_split', 'extract', 'scan', 'conclusions', 'review', 'terms', 'knowledge', 'compare'));--> statement-breakpoint
ALTER TABLE "job_logs" ADD CONSTRAINT "job_log_step_valid" CHECK ("job_logs"."step" in ('check', 'fetch', 'place', 'publish', 'split', 'publish_split', 'extract', 'scan', 'conclusions', 'review', 'terms', 'knowledge', 'compare'));
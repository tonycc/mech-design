CREATE TABLE "document_conclusions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "document_conclusions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"upload_id" integer NOT NULL,
	"page_no" integer,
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
	"terms" jsonb,
	"record_id" text,
	"review_item_id" integer,
	"settled" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_pages" (
	"upload_id" integer NOT NULL,
	"no" integer NOT NULL,
	"heading" text,
	"first_line" integer,
	"state" text NOT NULL,
	"text" text NOT NULL,
	"scanned" boolean DEFAULT false NOT NULL,
	"problem" text,
	"pictures" boolean DEFAULT false NOT NULL,
	"split" boolean DEFAULT false NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "document_pages_upload_id_no_pk" PRIMARY KEY("upload_id","no"),
	CONSTRAINT "document_page_state_valid" CHECK ("document_pages"."state" in ('to_extract', 'ready', 'to_scan', 'unclear', 'blank', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_kind_valid";--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_step_valid";--> statement-breakpoint
ALTER TABLE "job_logs" DROP CONSTRAINT "job_log_step_valid";--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "processed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "document_conclusions" ADD CONSTRAINT "document_conclusions_upload_id_uploaded_files_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_conclusions" ADD CONSTRAINT "document_conclusions_review_item_id_review_items_id_fk" FOREIGN KEY ("review_item_id") REFERENCES "public"."review_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_pages" ADD CONSTRAINT "document_pages_upload_id_uploaded_files_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."uploaded_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_conclusions_upload" ON "document_conclusions" USING btree ("upload_id");--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_kind_valid" CHECK ("ingest_jobs"."kind" in ('fetch', 'upload', 'document', 'retry', 'status', 'members', 'split'));--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_step_valid" CHECK ("ingest_jobs"."step" in ('check', 'fetch', 'place', 'publish', 'split', 'publish_split', 'extract', 'scan', 'conclusions', 'review', 'terms'));--> statement-breakpoint
ALTER TABLE "job_logs" ADD CONSTRAINT "job_log_step_valid" CHECK ("job_logs"."step" in ('check', 'fetch', 'place', 'publish', 'split', 'publish_split', 'extract', 'scan', 'conclusions', 'review', 'terms'));
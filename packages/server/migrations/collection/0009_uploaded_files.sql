CREATE TABLE "uploaded_files" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "uploaded_files_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"ref_id" text,
	"domain_id" text NOT NULL,
	"kind" text NOT NULL,
	"file_name" text,
	"format" text,
	"path" text,
	"sha256" text,
	"publication" text,
	"title" text NOT NULL,
	"author_or_publisher" text,
	"edition" text,
	"url" text,
	"job_id" integer,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uploaded_files_ref_id_unique" UNIQUE("ref_id"),
	CONSTRAINT "uploaded_files_sha256_unique" UNIQUE("sha256"),
	CONSTRAINT "uploaded_file_kind_valid" CHECK ("uploaded_files"."kind" in ('paper', 'standard', 'handbook', 'product_literature', 'patent')),
	CONSTRAINT "uploaded_file_format_valid" CHECK ("uploaded_files"."format" in ('pdf', 'html', 'txt'))
);
--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_kind_valid";--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_job_id_ingest_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."ingest_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "uploaded_files_domain" ON "uploaded_files" USING btree ("domain_id");--> statement-breakpoint
CREATE INDEX "uploaded_files_publication" ON "uploaded_files" USING btree ("publication");--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_kind_valid" CHECK ("ingest_jobs"."kind" in ('fetch', 'upload', 'retry', 'status', 'members'));
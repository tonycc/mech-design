CREATE TABLE "label_failures" (
	"domain_id" text NOT NULL,
	"family_id" text NOT NULL,
	"slots" jsonb NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "label_failures_domain_id_family_id_pk" PRIMARY KEY("domain_id","family_id")
);
--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_kind_valid";--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_kind_valid" CHECK ("ingest_jobs"."kind" in ('fetch', 'upload', 'document', 'retry', 'status', 'members', 'split', 'label', 'knowledge'));
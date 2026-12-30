ALTER TABLE "ingest_jobs" ADD COLUMN "origin" jsonb;--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD COLUMN "parent_id" integer;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "requested_by" text;--> statement-breakpoint
CREATE INDEX "ingest_jobs_parent" ON "ingest_jobs" USING btree ("parent_id");
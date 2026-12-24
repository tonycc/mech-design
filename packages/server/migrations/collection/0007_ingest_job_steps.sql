CREATE TABLE "job_logs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "job_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"job_id" integer NOT NULL,
	"step" text NOT NULL,
	"level" text NOT NULL,
	"message" text NOT NULL,
	"logged_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "job_log_step_valid" CHECK ("job_logs"."step" in ('check', 'fetch', 'place', 'publish', 'split', 'publish_split')),
	CONSTRAINT "job_log_level_valid" CHECK ("job_logs"."level" in ('ok', 'warn', 'bad'))
);
--> statement-breakpoint
CREATE TABLE "legal_status_checks" (
	"doc_id" text PRIMARY KEY NOT NULL,
	"first" text NOT NULL,
	"latest" text NOT NULL,
	"changed_from" text,
	"changed_on" date,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "schedules" (
	"kind" text PRIMARY KEY NOT NULL,
	"days" integer NOT NULL,
	"enabled" boolean NOT NULL,
	"next_run_at" timestamp with time zone NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "schedule_kind_valid" CHECK ("schedules"."kind" in ('status', 'members')),
	CONSTRAINT "schedule_days_valid" CHECK ("schedules"."days" between 1 and 365)
);
--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_state_valid";--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD COLUMN "place" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD COLUMN "step" text;--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD COLUMN "targets" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD COLUMN "problem" text;--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD COLUMN "runs" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD COLUMN "interruptions" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "job_logs" ADD CONSTRAINT "job_logs_job_id_ingest_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."ingest_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_logs_job" ON "job_logs" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ingest_jobs_open" ON "ingest_jobs" USING btree ("kind","request") WHERE state in ('queued', 'running', 'failed');--> statement-breakpoint
-- 以前的任务没有记下品类和进度，不能重试；没有做完的一律关闭
UPDATE "ingest_jobs" SET "kind" = case when "retry" then 'retry' else 'fetch' end, "step" = 'fetch', "runs" = 1,
	"finished_at" = coalesce("finished_at", now()), "state" = case when "state" in ('done', 'needs_slots') then "state" else 'closed' end;--> statement-breakpoint
INSERT INTO "job_logs" ("job_id", "step", "level", "message", "logged_at")
	SELECT j."id", 'fetch', 'warn', n."message", j."finished_at" FROM "ingest_jobs" j, jsonb_array_elements_text(j."notes") WITH ORDINALITY AS n("message", "at") ORDER BY j."id", n."at";--> statement-breakpoint
ALTER TABLE "ingest_jobs" ALTER COLUMN "kind" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ingest_jobs" ALTER COLUMN "step" SET NOT NULL;--> statement-breakpoint
INSERT INTO "schedules" ("kind", "days", "enabled", "next_run_at") VALUES ('status', 30, true, now() + interval '30 days'), ('members', 90, true, now() + interval '90 days');--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP COLUMN "retry";--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP COLUMN "notes";--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_kind_valid" CHECK ("ingest_jobs"."kind" in ('fetch', 'retry', 'status', 'members'));--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_step_valid" CHECK ("ingest_jobs"."step" in ('check', 'fetch', 'place', 'publish', 'split', 'publish_split'));--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_state_valid" CHECK ("ingest_jobs"."state" in ('queued', 'running', 'done', 'needs_slots', 'failed', 'closed'));
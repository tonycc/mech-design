CREATE TABLE "review_items" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "review_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"target" text,
	"title" text NOT NULL,
	"reason" text,
	"draft" jsonb,
	"action" text,
	"detail" text,
	"handled_by" text,
	"handled_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_action_valid" CHECK ("review_items"."action" in ('reviewed', 'returned', 'resplit', 'refetch', 'kinds', 'slots', 'edited', 'dropped')),
	CONSTRAINT "review_handled_complete" CHECK (("review_items"."action" is null) = ("review_items"."handled_by" is null) and ("review_items"."action" is null) = ("review_items"."handled_on" is null)),
	CONSTRAINT "review_open_needs_draft" CHECK (("review_items"."action" is not null or ("review_items"."draft" is not null and "review_items"."reason" is not null)) and ("review_items"."action" not in ('edited', 'dropped') or "review_items"."draft" is not null))
);
--> statement-breakpoint
ALTER TABLE "ingest_jobs" DROP CONSTRAINT "ingest_job_kind_valid";--> statement-breakpoint
ALTER TABLE "unplaced_families" ADD COLUMN "claim" jsonb;--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_job_kind_valid" CHECK ("ingest_jobs"."kind" in ('fetch', 'upload', 'retry', 'status', 'members', 'split'));
CREATE TABLE "record_changes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "record_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"target" text NOT NULL,
	"title" text NOT NULL,
	"payload" jsonb NOT NULL,
	"base_hash" text NOT NULL,
	"proposed_by" text NOT NULL,
	"proposed_on" date NOT NULL,
	"version" integer,
	CONSTRAINT "record_change_kind_valid" CHECK ("record_changes"."kind" in ('correction', 'approval', 'term'))
);
--> statement-breakpoint
CREATE TABLE "records_commits" (
	"only" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"token" uuid DEFAULT gen_random_uuid() NOT NULL,
	"files" jsonb NOT NULL,
	CONSTRAINT "records_commit_single" CHECK ("records_commits"."only")
);
--> statement-breakpoint
CREATE TABLE "releases" (
	"version" integer PRIMARY KEY NOT NULL,
	"published_by" text NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "release_version_positive" CHECK ("releases"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "record_changes" ADD CONSTRAINT "record_changes_version_releases_version_fk" FOREIGN KEY ("version") REFERENCES "public"."releases"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "record_changes_pending" ON "record_changes" USING btree ("kind","target") WHERE version is null;
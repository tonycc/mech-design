CREATE TABLE "library_history" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"kind" text NOT NULL,
	"record_id" text NOT NULL,
	"domain_id" text NOT NULL,
	"content" json,
	"action" text NOT NULL,
	"by" text,
	"job_id" integer,
	"version" integer,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_history_kind_valid" CHECK ("library_history"."kind" in ('domain', 'family', 'patent', 'text', 'knowledge', 'reference', 'coverage'))
);
--> statement-breakpoint
CREATE TABLE "library_records" (
	"kind" text NOT NULL,
	"id" text NOT NULL,
	"domain_id" text NOT NULL,
	"content" json NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_records_kind_id_pk" PRIMARY KEY("kind","id"),
	CONSTRAINT "library_record_kind_valid" CHECK ("library_records"."kind" in ('domain', 'family', 'patent', 'text', 'knowledge', 'reference', 'coverage'))
);
--> statement-breakpoint
CREATE TABLE "library_state" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"revision" integer NOT NULL,
	"rules" text NOT NULL,
	CONSTRAINT "library_state_single" CHECK ("library_state"."id" = 1)
);
--> statement-breakpoint
CREATE INDEX "library_history_record" ON "library_history" USING btree ("kind","record_id","id");--> statement-breakpoint
ALTER TABLE "wiki_pages" DROP COLUMN "stale";
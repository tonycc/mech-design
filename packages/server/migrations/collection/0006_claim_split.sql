CREATE TABLE "unplaced_families" (
	"family_id" text PRIMARY KEY NOT NULL,
	"domain_id" text NOT NULL,
	"title" text NOT NULL,
	"request" text NOT NULL,
	"reason" text NOT NULL,
	"publications" jsonb NOT NULL,
	"held_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "setup_state" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"code_hash" text,
	"finished_at" timestamp with time zone,
	CONSTRAINT "setup_state_single" CHECK ("setup_state"."id" = 1)
);

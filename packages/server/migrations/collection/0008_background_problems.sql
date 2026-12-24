CREATE TABLE "background_problems" (
	"kind" text PRIMARY KEY NOT NULL,
	"message" text,
	CONSTRAINT "background_kind_valid" CHECK ("background_problems"."kind" in ('retry', 'schedule', 'publish'))
);

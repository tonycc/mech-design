ALTER TABLE "library_state" ADD COLUMN "exported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "library_state" ADD COLUMN "exported_by" text;
ALTER TABLE "extracted_conclusions" ADD COLUMN "added" jsonb;--> statement-breakpoint
ALTER TABLE "extracted_conclusions" ADD COLUMN "absent" boolean DEFAULT false NOT NULL;
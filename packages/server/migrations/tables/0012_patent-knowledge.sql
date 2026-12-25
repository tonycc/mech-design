ALTER TABLE "design_knowledge" ADD COLUMN "source_quotes" jsonb;--> statement-breakpoint
ALTER TABLE "design_knowledge" ADD COLUMN "source_changed" boolean DEFAULT false NOT NULL;
ALTER TABLE "domain_vocabularies" ADD COLUMN "name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "domain_vocabularies" ADD COLUMN "slot_names" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "patent_claims" ADD COLUMN "scope_difference_note" text;--> statement-breakpoint
ALTER TABLE "patent_documents" ADD COLUMN "scope_vs_us" text;
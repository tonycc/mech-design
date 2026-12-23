CREATE TABLE "domain_vocabularies" (
	"domain_id" text PRIMARY KEY NOT NULL,
	"component_slots" jsonb NOT NULL,
	"structure_terms" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "design_knowledge" ADD COLUMN "search_text" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "patent_claims" ADD COLUMN "search_text" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "patent_documents" ADD COLUMN "search_text" text DEFAULT '' NOT NULL;
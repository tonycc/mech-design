ALTER TABLE "design_knowledge" ADD COLUMN "reviewed_on" date;--> statement-breakpoint
ALTER TABLE "patent_claims" ADD COLUMN "kind_confirmed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "patent_documents" ADD COLUMN "reviewed_by" text;--> statement-breakpoint
ALTER TABLE "patent_documents" ADD COLUMN "reviewed_on" date;--> statement-breakpoint
ALTER TABLE "patent_documents" ADD COLUMN "awaiting" text;
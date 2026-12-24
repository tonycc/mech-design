ALTER TABLE "patent_documents" DROP CONSTRAINT "patent_parse_state_valid";--> statement-breakpoint
ALTER TABLE "patent_documents" ADD COLUMN "description_complete" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "patent_documents" ADD CONSTRAINT "patent_parse_state_valid" CHECK ("patent_documents"."parse_state" in ('elements_done', 'not_split', 'not_fetched', 'failed'));
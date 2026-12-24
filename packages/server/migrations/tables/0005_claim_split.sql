ALTER TABLE "patent_documents" ADD COLUMN "split_problem" text;--> statement-breakpoint
ALTER TABLE "patent_documents" ADD COLUMN "same_model_review" boolean DEFAULT false NOT NULL;
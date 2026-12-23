ALTER TABLE "design_knowledge" DROP CONSTRAINT "knowledge_kind_valid";--> statement-breakpoint
ALTER TABLE "design_knowledge" ADD COLUMN "symptom_tags" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "design_knowledge" ADD COLUMN "structure_terms" jsonb;--> statement-breakpoint
ALTER TABLE "design_knowledge" ADD COLUMN "equivalence_risk" text;--> statement-breakpoint
ALTER TABLE "design_knowledge" ADD COLUMN "related_records" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "domain_vocabularies" ADD COLUMN "symptom_tags" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "patent_documents" ADD COLUMN "symptom_tags" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "design_knowledge" ADD CONSTRAINT "structure_needs_terms" CHECK (("design_knowledge"."kind" = 'structure') = ("design_knowledge"."structure_terms" is not null));--> statement-breakpoint
ALTER TABLE "design_knowledge" ADD CONSTRAINT "knowledge_kind_valid" CHECK ("design_knowledge"."kind" in ('mechanism', 'baseline', 'material', 'tolerance', 'failure_mode', 'design_around', 'term', 'structure'));
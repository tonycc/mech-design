-- 以前的记录都带着品类和部位，格式不再支持，全部清空；只有本机开发用的数据库会走到这里，客户服务器上的旧版本在升级之前就被拦下。账号、会话、令牌和调用记录保留
TRUNCATE "library_records", "library_history", "patent_claims", "patent_rights", "patent_documents", "design_knowledge", "wiki_pages", "error_reports", "customer_register_checks", "domain_overrides";--> statement-breakpoint
-- 留着这一行，启动时就不再导入本机的记录文件
UPDATE "library_state" SET "revision" = "revision" + 1, "rules" = '', "exported_at" = NULL, "exported_by" = NULL;--> statement-breakpoint
CREATE TABLE "vocabulary" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"structure_terms" jsonb NOT NULL,
	"symptom_tags" jsonb NOT NULL,
	CONSTRAINT "vocabulary_single" CHECK ("vocabulary"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "domain_vocabularies" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "patent_coverage" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "domain_vocabularies" CASCADE;--> statement-breakpoint
DROP TABLE "patent_coverage" CASCADE;--> statement-breakpoint
ALTER TABLE "library_history" DROP CONSTRAINT "library_history_kind_valid";--> statement-breakpoint
ALTER TABLE "library_records" DROP CONSTRAINT "library_record_kind_valid";--> statement-breakpoint
DROP INDEX "patent_documents_slots";--> statement-breakpoint
DROP INDEX "design_knowledge_metric";--> statement-breakpoint
ALTER TABLE "patent_documents" ADD COLUMN "summary" text;--> statement-breakpoint
ALTER TABLE "patent_documents" ADD COLUMN "summary_problem" text;--> statement-breakpoint
CREATE INDEX "design_knowledge_metric" ON "design_knowledge" USING btree ("metric","value");--> statement-breakpoint
ALTER TABLE "design_knowledge" DROP COLUMN "domain_id";--> statement-breakpoint
ALTER TABLE "patent_documents" DROP COLUMN "domain_slots";--> statement-breakpoint
ALTER TABLE "patent_documents" DROP COLUMN "slots_unchecked";--> statement-breakpoint
ALTER TABLE "wiki_pages" DROP COLUMN "domain_id";--> statement-breakpoint
ALTER TABLE "domain_overrides" DROP COLUMN "domain_id";--> statement-breakpoint
ALTER TABLE "error_reports" DROP COLUMN "domain_id";--> statement-breakpoint
ALTER TABLE "library_history" DROP COLUMN "domain_id";--> statement-breakpoint
ALTER TABLE "library_records" DROP COLUMN "domain_id";--> statement-breakpoint
ALTER TABLE "library_history" ADD CONSTRAINT "library_history_kind_valid" CHECK ("library_history"."kind" in ('vocabulary', 'family', 'patent', 'text', 'knowledge', 'reference'));--> statement-breakpoint
ALTER TABLE "library_records" ADD CONSTRAINT "library_record_kind_valid" CHECK ("library_records"."kind" in ('vocabulary', 'family', 'patent', 'text', 'knowledge', 'reference'));
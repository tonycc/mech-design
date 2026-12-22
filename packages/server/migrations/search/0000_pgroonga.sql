CREATE EXTENSION IF NOT EXISTS pgroonga;
--> statement-breakpoint
CREATE INDEX patent_documents_search ON patent_documents USING pgroonga (title, description);
--> statement-breakpoint
CREATE INDEX patent_claims_search ON patent_claims USING pgroonga (text);
--> statement-breakpoint
CREATE INDEX design_knowledge_search ON design_knowledge USING pgroonga (statement, conditions);
--> statement-breakpoint
CREATE INDEX wiki_pages_search ON wiki_pages USING pgroonga (title, body);

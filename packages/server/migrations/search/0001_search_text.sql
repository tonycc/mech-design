-- 字母和数字也按相邻两字符切分，这样走不走索引都是“包含即命中”，结果一致
DROP INDEX patent_documents_search;
--> statement-breakpoint
DROP INDEX patent_claims_search;
--> statement-breakpoint
DROP INDEX design_knowledge_search;
--> statement-breakpoint
CREATE INDEX patent_documents_search ON patent_documents USING pgroonga (search_text) WITH (tokenizer='TokenBigramSplitSymbolAlphaDigit');
--> statement-breakpoint
CREATE INDEX patent_claims_search ON patent_claims USING pgroonga (search_text) WITH (tokenizer='TokenBigramSplitSymbolAlphaDigit');
--> statement-breakpoint
CREATE INDEX design_knowledge_search ON design_knowledge USING pgroonga (search_text) WITH (tokenizer='TokenBigramSplitSymbolAlphaDigit');

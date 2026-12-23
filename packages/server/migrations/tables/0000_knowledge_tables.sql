CREATE TABLE "design_knowledge" (
	"record_id" text PRIMARY KEY NOT NULL,
	"domain_id" text NOT NULL,
	"kind" text NOT NULL,
	"statement" text NOT NULL,
	"literal_check" text,
	"sub_architecture" text,
	"applies_to" jsonb,
	"metric" text,
	"value" double precision,
	"unit" text,
	"severity" text,
	"required_measure" text,
	"sources" jsonb NOT NULL,
	"cited_references" jsonb NOT NULL,
	"conditions" text NOT NULL,
	"credibility" text NOT NULL,
	"reviewed_by" text,
	"content_hash" text NOT NULL,
	CONSTRAINT "knowledge_kind_valid" CHECK ("design_knowledge"."kind" in ('mechanism', 'baseline', 'material', 'tolerance', 'failure_mode', 'design_around', 'term')),
	CONSTRAINT "knowledge_needs_source" CHECK (jsonb_array_length("design_knowledge"."sources") > 0),
	CONSTRAINT "knowledge_value_needs_unit" CHECK ("design_knowledge"."value" is null or ("design_knowledge"."metric" is not null and "design_knowledge"."unit" is not null))
);
--> statement-breakpoint
CREATE TABLE "patent_claims" (
	"doc_id" text NOT NULL,
	"claim_no" integer NOT NULL,
	"kind" text NOT NULL,
	"refers_to" jsonb NOT NULL,
	"text" text NOT NULL,
	"elements" jsonb,
	"content_hash" text NOT NULL,
	CONSTRAINT "patent_claims_doc_id_claim_no_pk" PRIMARY KEY("doc_id","claim_no"),
	CONSTRAINT "patent_claim_kind_valid" CHECK ("patent_claims"."kind" in ('independent', 'dependent', 'cross_reference', 'to_confirm', 'deleted'))
);
--> statement-breakpoint
CREATE TABLE "patent_coverage" (
	"domain_id" text NOT NULL,
	"country" text NOT NULL,
	"component_slot" text NOT NULL,
	"query" text NOT NULL,
	"data_source" text NOT NULL,
	"searched_on" date NOT NULL,
	"official_check_result" text,
	"official_check_note" text,
	"checked_by" text,
	"valid_until" date NOT NULL,
	CONSTRAINT "patent_coverage_domain_id_country_component_slot_pk" PRIMARY KEY("domain_id","country","component_slot"),
	CONSTRAINT "coverage_check_result_valid" CHECK ("patent_coverage"."official_check_result" in ('一致', '不一致'))
);
--> statement-breakpoint
CREATE TABLE "patent_documents" (
	"doc_id" text PRIMARY KEY NOT NULL,
	"family_id" text NOT NULL,
	"title" text NOT NULL,
	"assignee_or_author" text NOT NULL,
	"members_checked_on" date NOT NULL,
	"applicable_architectures" jsonb NOT NULL,
	"country" text NOT NULL,
	"patent_right_type" text NOT NULL,
	"publications" jsonb NOT NULL,
	"effective_publication" text NOT NULL,
	"text_language" text NOT NULL,
	"parse_state" text NOT NULL,
	"grant_state" text NOT NULL,
	"relations" jsonb NOT NULL,
	"domain_slots" jsonb NOT NULL,
	"source_url" text NOT NULL,
	"evidence_anchors" jsonb,
	"description" text NOT NULL,
	CONSTRAINT "patent_right_type_valid" CHECK ("patent_documents"."patent_right_type" in ('invention', 'utility_model', 'design')),
	CONSTRAINT "patent_parse_state_valid" CHECK ("patent_documents"."parse_state" in ('elements_done', 'not_split', 'failed')),
	CONSTRAINT "patent_grant_state_valid" CHECK ("patent_documents"."grant_state" in ('granted', 'published_only', 'unknown'))
);
--> statement-breakpoint
CREATE TABLE "patent_rights" (
	"doc_id" text NOT NULL,
	"country" text NOT NULL,
	"public_source_status" text NOT NULL,
	"official_register_verified" boolean NOT NULL,
	"status_light" text NOT NULL,
	"est_expiry" date,
	"note" text,
	"checked_by" text,
	"checked_on" date,
	CONSTRAINT "patent_rights_doc_id_country_pk" PRIMARY KEY("doc_id","country"),
	CONSTRAINT "patent_source_status_valid" CHECK ("patent_rights"."public_source_status" in ('GRANTED_ACTIVE', 'PENDING', 'INACTIVE_REPORTED', 'UNKNOWN', 'PARSE_FAILED')),
	CONSTRAINT "patent_status_light_valid" CHECK ("patent_rights"."status_light" in ('RED', 'YELLOW', 'WHITE')),
	CONSTRAINT "white_light_needs_register_check" CHECK ("patent_rights"."status_light" <> 'WHITE' or ("patent_rights"."official_register_verified" and "patent_rights"."checked_by" is not null and "patent_rights"."checked_on" is not null))
);
--> statement-breakpoint
CREATE TABLE "wiki_pages" (
	"slug" text PRIMARY KEY NOT NULL,
	"domain_id" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"citations" jsonb NOT NULL,
	"stale" boolean NOT NULL
);
--> statement-breakpoint
ALTER TABLE "patent_claims" ADD CONSTRAINT "patent_claims_doc_id_patent_documents_doc_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."patent_documents"("doc_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patent_rights" ADD CONSTRAINT "patent_rights_doc_id_patent_documents_doc_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."patent_documents"("doc_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "design_knowledge_metric" ON "design_knowledge" USING btree ("domain_id","metric","value");--> statement-breakpoint
CREATE INDEX "patent_documents_family" ON "patent_documents" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "patent_documents_slots" ON "patent_documents" USING gin ("domain_slots");--> statement-breakpoint
CREATE INDEX "patent_rights_country" ON "patent_rights" USING btree ("country");
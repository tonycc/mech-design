CREATE TABLE "domain_overrides" (
	"kind" text NOT NULL,
	"target_id" text NOT NULL,
	"domain_id" text NOT NULL,
	"set_by" text NOT NULL,
	"set_on" date NOT NULL,
	CONSTRAINT "domain_overrides_kind_target_id_pk" PRIMARY KEY("kind","target_id"),
	CONSTRAINT "override_kind_valid" CHECK ("domain_overrides"."kind" in ('knowledge_disabled')),
	CONSTRAINT "override_target_filled" CHECK (btrim("domain_overrides"."target_id") <> ''),
	CONSTRAINT "override_set_by_filled" CHECK (btrim("domain_overrides"."set_by") <> '')
);
--> statement-breakpoint
ALTER TABLE "error_reports" ADD CONSTRAINT "error_report_status_valid" CHECK ("error_reports"."status" in ('open', 'corrected', 'transferred', 'rejected'));--> statement-breakpoint
ALTER TABLE "error_reports" ADD CONSTRAINT "error_report_resolution_complete" CHECK (num_nonnulls("error_reports"."resolution_note", "error_reports"."resolved_by", "error_reports"."resolved_on") = case when "error_reports"."status" = 'open' then 0 else 3 end);
CREATE TABLE "customer_register_checks" (
	"doc_id" text NOT NULL,
	"country" text NOT NULL,
	"status_light" text NOT NULL,
	"register_name" text NOT NULL,
	"query_ref" text NOT NULL,
	"checked_by" text NOT NULL,
	"checked_on" date NOT NULL,
	"note" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_register_checks_doc_id_country_pk" PRIMARY KEY("doc_id","country"),
	CONSTRAINT "customer_check_light_valid" CHECK ("customer_register_checks"."status_light" in ('RED', 'YELLOW', 'WHITE')),
	CONSTRAINT "customer_check_register_filled" CHECK (btrim("customer_register_checks"."register_name") <> ''),
	CONSTRAINT "customer_check_query_filled" CHECK (btrim("customer_register_checks"."query_ref") <> ''),
	CONSTRAINT "customer_check_checker_filled" CHECK (btrim("customer_register_checks"."checked_by") <> '')
);
--> statement-breakpoint
CREATE TABLE "error_reports" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "error_reports_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"target_hash" text,
	"domain_id" text,
	"description" text NOT NULL,
	"reported_by" text NOT NULL,
	"reported_on" date NOT NULL,
	"status" text NOT NULL,
	"resolution_note" text,
	"resolved_by" text,
	"resolved_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "error_report_target_type_filled" CHECK (btrim("error_reports"."target_type") <> ''),
	CONSTRAINT "error_report_target_id_filled" CHECK (btrim("error_reports"."target_id") <> ''),
	CONSTRAINT "error_report_description_filled" CHECK (btrim("error_reports"."description") <> ''),
	CONSTRAINT "error_report_reported_by_filled" CHECK (btrim("error_reports"."reported_by") <> ''),
	CONSTRAINT "error_report_status_filled" CHECK (btrim("error_reports"."status") <> '')
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"username" text NOT NULL,
	"display_name" text NOT NULL,
	"role" text NOT NULL,
	"password_hash" text NOT NULL,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_unique" UNIQUE("username"),
	CONSTRAINT "user_username_filled" CHECK (btrim("users"."username") <> ''),
	CONSTRAINT "user_display_name_filled" CHECK (btrim("users"."display_name") <> ''),
	CONSTRAINT "user_role_filled" CHECK (btrim("users"."role") <> '')
);

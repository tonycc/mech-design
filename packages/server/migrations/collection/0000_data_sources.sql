CREATE TABLE "data_sources" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "data_sources_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"region" text NOT NULL,
	"url" text NOT NULL,
	"uses" jsonb NOT NULL,
	"method" text NOT NULL,
	"interval_seconds" integer,
	"retries" integer,
	"key_variable" text,
	"state" text NOT NULL,
	CONSTRAINT "data_source_name_unique" UNIQUE("name"),
	CONSTRAINT "data_source_kind_valid" CHECK ("data_sources"."kind" in ('patent', 'paper', 'standard_manual', 'vendor')),
	CONSTRAINT "data_source_method_valid" CHECK ("data_sources"."method" in ('by_number', 'api', 'import_list', 'upload', 'link_only')),
	CONSTRAINT "data_source_state_valid" CHECK ("data_sources"."state" in ('to_confirm', 'enabled', 'disabled')),
	CONSTRAINT "data_source_key_is_variable_name" CHECK ("data_sources"."key_variable" ~ '^SOURCE_KEY_[A-Z0-9_]+$'),
	CONSTRAINT "data_source_fetch_needs_limits" CHECK (not ("data_sources"."uses" ? 'fetch') or ("data_sources"."method" in ('by_number', 'api') and "data_sources"."url" <> '' and "data_sources"."interval_seconds" >= 1 and "data_sources"."interval_seconds" is not null and "data_sources"."retries" between 0 and 10 and "data_sources"."retries" is not null))
);

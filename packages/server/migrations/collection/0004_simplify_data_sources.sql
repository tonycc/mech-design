-- 编号 1 是内置的 Google Patents。以前可能改过它的地址或获取方式，页面上已不能改回，先恢复；原来不能抓取的停用
UPDATE "data_sources" SET "state" = case when "state" = 'enabled' and "kind" = 'patent' and "method" = 'by_number' and "uses" ? 'fetch' then 'enabled' else 'disabled' end,
	"url" = 'https://patents.google.com', "kind" = 'patent', "method" = 'by_number', "uses" = '["fetch"]', "key_variable" = null,
	"interval_seconds" = coalesce("interval_seconds", 5), "retries" = coalesce("retries", 3) WHERE "id" = 1;--> statement-breakpoint
-- 只留程序能抓取的数据源。取过原件的有记录引用，不能删，改为停用
DELETE FROM "data_sources" d WHERE not ("kind" = 'patent' and "method" = 'by_number' and "uses" ? 'fetch')
	and not exists (select 1 from "fetch_attempts" f where f."source_id" = d."id") and not exists (select 1 from "raw_files" r where r."source_id" = d."id");--> statement-breakpoint
UPDATE "data_sources" SET "state" = 'disabled', "interval_seconds" = coalesce("interval_seconds", 5), "retries" = coalesce("retries", 3) WHERE "state" = 'to_confirm' or not ("kind" = 'patent' and "method" = 'by_number' and "uses" ? 'fetch');--> statement-breakpoint
ALTER TABLE "data_sources" DROP CONSTRAINT "data_source_kind_valid";--> statement-breakpoint
ALTER TABLE "data_sources" DROP CONSTRAINT "data_source_method_valid";--> statement-breakpoint
ALTER TABLE "data_sources" DROP CONSTRAINT "data_source_key_is_variable_name";--> statement-breakpoint
ALTER TABLE "data_sources" DROP CONSTRAINT "data_source_fetch_needs_limits";--> statement-breakpoint
ALTER TABLE "data_sources" DROP CONSTRAINT "data_source_state_valid";--> statement-breakpoint
ALTER TABLE "data_sources" ALTER COLUMN "interval_seconds" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "data_sources" ALTER COLUMN "retries" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "data_sources" DROP COLUMN "kind";--> statement-breakpoint
ALTER TABLE "data_sources" DROP COLUMN "region";--> statement-breakpoint
ALTER TABLE "data_sources" DROP COLUMN "uses";--> statement-breakpoint
ALTER TABLE "data_sources" DROP COLUMN "method";--> statement-breakpoint
ALTER TABLE "data_sources" DROP COLUMN "key_variable";--> statement-breakpoint
ALTER TABLE "data_sources" ADD CONSTRAINT "data_source_limits_valid" CHECK ("data_sources"."interval_seconds" >= 1 and "data_sources"."retries" between 0 and 10);--> statement-breakpoint
ALTER TABLE "data_sources" ADD CONSTRAINT "data_source_state_valid" CHECK ("data_sources"."state" in ('enabled', 'disabled'));
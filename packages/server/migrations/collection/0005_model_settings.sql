CREATE TABLE "model_settings" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "model_settings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"api" text NOT NULL,
	"url" text NOT NULL,
	"model" text NOT NULL,
	"sealed_key" text,
	"revision" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "model_name_unique" UNIQUE("name"),
	CONSTRAINT "model_api_valid" CHECK ("model_settings"."api" in ('openai', 'anthropic', 'gemini'))
);
--> statement-breakpoint
CREATE TABLE "model_steps" (
	"step" text PRIMARY KEY NOT NULL,
	"model_id" integer NOT NULL,
	CONSTRAINT "model_step_valid" CHECK ("model_steps"."step" in ('split', 'review', 'slots', 'knowledge', 'knowledge_review', 'scan', 'conclusions', 'terms'))
);
--> statement-breakpoint
ALTER TABLE "model_steps" ADD CONSTRAINT "model_steps_model_id_model_settings_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."model_settings"("id") ON DELETE cascade ON UPDATE no action;
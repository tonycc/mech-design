CREATE TABLE "mcp_calls" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mcp_calls_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"token_id" integer NOT NULL,
	"called_at" timestamp with time zone DEFAULT now() NOT NULL,
	"tool" text NOT NULL,
	"arguments" jsonb,
	"outcome" text NOT NULL,
	CONSTRAINT "mcp_call_outcome_valid" CHECK ("mcp_calls"."outcome" in ('ok', 'failed', 'refused'))
);
--> statement-breakpoint
CREATE TABLE "mcp_tokens" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mcp_tokens_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"user_id" integer NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "mcp_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "mcp_token_name_filled" CHECK (btrim("mcp_tokens"."name") <> '')
);
--> statement-breakpoint
ALTER TABLE "mcp_calls" ADD CONSTRAINT "mcp_calls_token_id_mcp_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."mcp_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_tokens" ADD CONSTRAINT "mcp_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_calls_time" ON "mcp_calls" USING btree ("called_at");--> statement-breakpoint
CREATE INDEX "mcp_calls_token" ON "mcp_calls" USING btree ("token_id");--> statement-breakpoint
CREATE INDEX "mcp_tokens_user" ON "mcp_tokens" USING btree ("user_id");
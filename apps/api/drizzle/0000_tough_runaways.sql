CREATE TABLE "api_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"key_hash" text NOT NULL,
	"scope" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" text PRIMARY KEY NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"action" text NOT NULL,
	"actor" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"details" jsonb
);
--> statement-breakpoint
CREATE TABLE "combo_candidates" (
	"id" text PRIMARY KEY NOT NULL,
	"combo_id" text NOT NULL,
	"position" integer NOT NULL,
	"provider" text NOT NULL,
	"model_id" text NOT NULL,
	"account_allowlist" jsonb,
	"settings" jsonb
);
--> statement-breakpoint
CREATE TABLE "combos" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"policy" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "combos_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "models" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"model_id" text NOT NULL,
	"display_name" text NOT NULL,
	"context_limit" integer,
	"capabilities" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"credentials_enc" "bytea" NOT NULL,
	"enc_key_version" text NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_events" (
	"id" text PRIMARY KEY NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"request_id" text NOT NULL,
	"key_id" text,
	"requested" text NOT NULL,
	"selected_provider" text NOT NULL,
	"selected_model" text NOT NULL,
	"account_id" text,
	"status" integer NOT NULL,
	"error_category" text,
	"latency_ms" integer NOT NULL,
	"ttft_ms" integer,
	"tokens_in" integer,
	"tokens_out" integer,
	"attempts" jsonb NOT NULL,
	"fallback_count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "combo_candidates" ADD CONSTRAINT "combo_candidates_combo_id_combos_id_fk" FOREIGN KEY ("combo_id") REFERENCES "public"."combos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "api_keys_hash_idx" ON "api_keys" USING btree ("key_hash");--> statement-breakpoint
CREATE INDEX "api_keys_revoked_idx" ON "api_keys" USING btree ("revoked_at");--> statement-breakpoint
CREATE INDEX "audit_log_ts_idx" ON "audit_log" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "audit_log_target_idx" ON "audit_log" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "combo_candidates_combo_pos_idx" ON "combo_candidates" USING btree ("combo_id","position");--> statement-breakpoint
CREATE INDEX "combo_candidates_combo_id_idx" ON "combo_candidates" USING btree ("combo_id");--> statement-breakpoint
CREATE INDEX "combos_enabled_idx" ON "combos" USING btree ("enabled");--> statement-breakpoint
CREATE UNIQUE INDEX "models_provider_model_id_idx" ON "models" USING btree ("provider","model_id");--> statement-breakpoint
CREATE INDEX "models_enabled_idx" ON "models" USING btree ("enabled");--> statement-breakpoint
CREATE INDEX "provider_accounts_provider_idx" ON "provider_accounts" USING btree ("provider");--> statement-breakpoint
CREATE INDEX "provider_accounts_enabled_idx" ON "provider_accounts" USING btree ("enabled");--> statement-breakpoint
CREATE INDEX "usage_events_ts_idx" ON "usage_events" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "usage_events_key_id_ts_idx" ON "usage_events" USING btree ("key_id","ts");
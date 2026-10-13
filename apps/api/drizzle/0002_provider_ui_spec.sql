CREATE TABLE "provider_settings" (
	"provider" text PRIMARY KEY NOT NULL,
	"auto_fetch_models" boolean DEFAULT false NOT NULL,
	"auto_sync_models" boolean DEFAULT false NOT NULL,
	"auto_hide_failed_models" boolean DEFAULT false NOT NULL,
	"notice_ack" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_flows" (
	"state" text PRIMARY KEY NOT NULL,
	"preset" text NOT NULL,
	"pkce_verifier_enc" text NOT NULL,
	"session_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "provider_accounts" ADD COLUMN "auth_type" text DEFAULT 'api_key' NOT NULL;--> statement-breakpoint
ALTER TABLE "provider_accounts" ADD COLUMN "oauth_meta" jsonb;--> statement-breakpoint
ALTER TABLE "provider_accounts" ADD COLUMN "masked_identity" text;--> statement-breakpoint
ALTER TABLE "provider_accounts" ADD COLUMN "last_test_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "provider_accounts" ADD COLUMN "last_test_status" text;--> statement-breakpoint
ALTER TABLE "provider_accounts" ADD COLUMN "last_error_category" text;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "visible" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "api_format" text DEFAULT 'chat_completions' NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "supported_endpoints" jsonb DEFAULT '["chat"]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "last_test_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "last_test_status" text;--> statement-breakpoint
CREATE INDEX "oauth_flows_expires_at_idx" ON "oauth_flows" USING btree ("expires_at");

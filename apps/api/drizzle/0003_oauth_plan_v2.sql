ALTER TABLE "provider_accounts" ADD COLUMN "cred_rev" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "provider_accounts" ADD COLUMN "oauth_subject_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_accounts_oauth_subject_idx" ON "provider_accounts" ("provider", "oauth_subject_hash") WHERE "oauth_subject_hash" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_flows" ADD COLUMN "id" text;--> statement-breakpoint
UPDATE "oauth_flows" SET "id" = "state" WHERE "id" IS NULL;--> statement-breakpoint
ALTER TABLE "oauth_flows" ALTER COLUMN "id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_flows" DROP CONSTRAINT IF EXISTS "oauth_flows_pkey";--> statement-breakpoint
ALTER TABLE "oauth_flows" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "oauth_flows" ALTER COLUMN "state" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_flows" ALTER COLUMN "pkce_verifier_enc" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_flows" ADD COLUMN "flow_type" text DEFAULT 'pkce' NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_flows" ADD COLUMN "state_hash" text;--> statement-breakpoint
ALTER TABLE "oauth_flows" ADD COLUMN "account_id" text;--> statement-breakpoint
ALTER TABLE "oauth_flows" ADD COLUMN "status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_flows" ADD COLUMN "user_code" text;--> statement-breakpoint
ALTER TABLE "oauth_flows" ADD COLUMN "verification_uri" text;--> statement-breakpoint
ALTER TABLE "oauth_flows" ADD COLUMN "interval_s" integer;--> statement-breakpoint
ALTER TABLE "oauth_flows" ADD COLUMN "consumed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "oauth_flows_status_idx" ON "oauth_flows" USING btree ("status");--> statement-breakpoint
CREATE INDEX "oauth_flows_state_hash_idx" ON "oauth_flows" USING btree ("state_hash");--> statement-breakpoint
CREATE INDEX "oauth_flows_session_idx" ON "oauth_flows" USING btree ("session_id");

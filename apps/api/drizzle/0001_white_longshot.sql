CREATE TABLE "usage_steps" (
	"id" text PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"step_index" integer NOT NULL,
	"role" text NOT NULL,
	"provider" text NOT NULL,
	"model_id" text NOT NULL,
	"account_id" text,
	"status" integer NOT NULL,
	"error_category" text,
	"latency_ms" integer NOT NULL,
	"ttft_ms" integer,
	"tokens_in" integer,
	"tokens_out" integer,
	"cost_amount" double precision,
	"cost_basis" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "combo_candidates_combo_pos_idx";--> statement-breakpoint
ALTER TABLE "combo_candidates" ADD COLUMN "group" text DEFAULT 'main' NOT NULL;--> statement-breakpoint
ALTER TABLE "combo_candidates" ADD COLUMN "weight" integer;--> statement-breakpoint
ALTER TABLE "combos" ADD COLUMN "strategy" text DEFAULT 'fallback' NOT NULL;--> statement-breakpoint
ALTER TABLE "combos" ADD COLUMN "strategy_config" jsonb;--> statement-breakpoint
ALTER TABLE "combos" ADD COLUMN "budget" jsonb;--> statement-breakpoint
ALTER TABLE "combos" ADD COLUMN "schema_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "max_output_tokens" integer;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "price_input_per_mtok" double precision;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "price_output_per_mtok" double precision;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "price_currency" text DEFAULT 'USD' NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "price_source" text;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "price_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "combo_id" text;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "strategy" text;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "upstream_calls" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "cost_amount" double precision;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "cost_currency" text DEFAULT 'USD' NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "cost_basis" text;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "cost_charge" text;--> statement-breakpoint
ALTER TABLE "usage_steps" ADD CONSTRAINT "usage_steps_event_id_usage_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."usage_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "usage_steps_event_id_idx" ON "usage_steps" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "usage_steps_provider_model_idx" ON "usage_steps" USING btree ("provider","model_id");--> statement-breakpoint
CREATE UNIQUE INDEX "combo_candidates_combo_group_pos_idx" ON "combo_candidates" USING btree ("combo_id","group","position");--> statement-breakpoint
CREATE INDEX "usage_events_combo_id_ts_idx" ON "usage_events" USING btree ("combo_id","ts");
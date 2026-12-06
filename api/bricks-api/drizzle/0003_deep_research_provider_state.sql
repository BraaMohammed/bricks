ALTER TABLE "deep_research_records" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deep_research_runs" ADD COLUMN "provider_state" jsonb;
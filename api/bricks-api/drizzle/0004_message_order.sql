ALTER TABLE "deep_research_run_messages" ADD COLUMN IF NOT EXISTS "message_order" bigint;--> statement-breakpoint
UPDATE "deep_research_run_messages" SET "message_order" = sub.ord FROM (
  SELECT "id", row_number() OVER (PARTITION BY "run_id" ORDER BY "created_at", "id") AS ord
  FROM "deep_research_run_messages"
) AS sub
WHERE "deep_research_run_messages"."id" = sub."id";

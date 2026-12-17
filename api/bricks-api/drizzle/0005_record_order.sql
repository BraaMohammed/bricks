ALTER TABLE "deep_research_records" ADD COLUMN IF NOT EXISTS "record_order" bigint;--> statement-breakpoint
UPDATE "deep_research_records" SET "record_order" = sub.ord FROM (
  SELECT "id", row_number() OVER (PARTITION BY "run_id" ORDER BY "created_at", "id") AS ord
  FROM "deep_research_records"
) AS sub
WHERE "deep_research_records"."id" = sub."id";

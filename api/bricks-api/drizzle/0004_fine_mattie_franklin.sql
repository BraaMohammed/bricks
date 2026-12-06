ALTER TABLE "deep_research_run_messages" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
WITH ordered AS (
	SELECT id, row_number() OVER (
		PARTITION BY run_id ORDER BY created_at, id
	) - 1 AS position
	FROM "deep_research_run_messages"
)
UPDATE "deep_research_run_messages" AS messages
SET "position" = ordered.position
FROM ordered
WHERE messages.id = ordered.id;

ALTER TABLE "assessment_versions" ADD COLUMN IF NOT EXISTS "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "assessment_versions" ADD COLUMN IF NOT EXISTS "content_hash" text;--> statement-breakpoint
ALTER TABLE "assessment_versions" ADD COLUMN IF NOT EXISTS "content_urn" text;

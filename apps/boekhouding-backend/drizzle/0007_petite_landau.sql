ALTER TABLE "assessment_documents" ADD COLUMN IF NOT EXISTS "lineage" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "assessment_documents" ADD COLUMN IF NOT EXISTS "seq" bigint DEFAULT 0 NOT NULL;

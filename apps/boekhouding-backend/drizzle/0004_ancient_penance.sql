ALTER TABLE "assessment_instances" ADD COLUMN IF NOT EXISTS "last_modified_by" uuid;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "assessment_instances" ADD CONSTRAINT "assessment_instances_last_modified_by_users_id_fk" FOREIGN KEY ("last_modified_by") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

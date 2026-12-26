CREATE TABLE IF NOT EXISTS "assessment_edit_authors" (
	"assessment_edit_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	CONSTRAINT "assessment_edit_authors_assessment_edit_id_user_id_pk" PRIMARY KEY("assessment_edit_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "assessment_edits" ADD COLUMN IF NOT EXISTS "continued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "assessment_edits" ADD COLUMN IF NOT EXISTS "removed_since_joined" integer;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "assessment_edit_authors" ADD CONSTRAINT "assessment_edit_authors_assessment_edit_id_assessment_edits_id_fk" FOREIGN KEY ("assessment_edit_id") REFERENCES "assessment_edits"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "assessment_edit_authors" ADD CONSTRAINT "assessment_edit_authors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE no action ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

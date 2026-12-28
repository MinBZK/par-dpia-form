CREATE TABLE IF NOT EXISTS "assessment_document_rows" (
	"assessment_instance_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"row_index" integer NOT NULL,
	CONSTRAINT "assessment_document_rows_assessment_instance_id_request_id_pk" PRIMARY KEY("assessment_instance_id","request_id")
);
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "assessment_document_rows" ADD CONSTRAINT "assessment_document_rows_assessment_instance_id_assessment_instances_id_fk" FOREIGN KEY ("assessment_instance_id") REFERENCES "assessment_instances"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

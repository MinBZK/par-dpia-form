CREATE TABLE IF NOT EXISTS "assessment_document_clients" (
	"assessment_instance_id" uuid NOT NULL,
	"client_id" bigint NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assessment_document_clients_assessment_instance_id_client_id_pk" PRIMARY KEY("assessment_instance_id","client_id")
);
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "assessment_document_clients" ADD CONSTRAINT "assessment_document_clients_assessment_instance_id_assessment_instances_id_fk" FOREIGN KEY ("assessment_instance_id") REFERENCES "assessment_instances"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "assessment_document_clients" ADD CONSTRAINT "assessment_document_clients_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assessment_document_clients_user_idx" ON "assessment_document_clients" USING btree ("user_id");

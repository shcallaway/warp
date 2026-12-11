CREATE TABLE "auto_link_exclusions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"auto_links_enabled" boolean DEFAULT false NOT NULL,
	"max_auto_links" integer DEFAULT 20 NOT NULL,
	"anthropic_key_encrypted" text,
	"anthropic_key_last4" text,
	"anthropic_key_invalid" boolean DEFAULT false NOT NULL,
	"last_auto_run_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "links" ADD COLUMN "origin" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "auto_link_exclusions" ADD CONSTRAINT "auto_link_exclusions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "auto_excl_user_url_idx" ON "auto_link_exclusions" USING btree ("user_id","url");
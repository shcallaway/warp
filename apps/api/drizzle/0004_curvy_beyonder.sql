CREATE TABLE "reroll_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"position" integer NOT NULL,
	"to_url" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reroll_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text NOT NULL,
	"slug" text NOT NULL,
	"link_id" uuid,
	"original_url" text NOT NULL,
	"ai_urls" jsonb,
	"settled_url" text,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reroll_events" ADD CONSTRAINT "reroll_events_session_id_reroll_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."reroll_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reroll_events" ADD CONSTRAINT "reroll_events_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reroll_sessions" ADD CONSTRAINT "reroll_sessions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reroll_sessions" ADD CONSTRAINT "reroll_sessions_link_id_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."links"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reroll_events_session_idx" ON "reroll_events" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "reroll_events_user_created_idx" ON "reroll_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "reroll_sessions_user_client_idx" ON "reroll_sessions" USING btree ("user_id","client_id");--> statement-breakpoint
CREATE INDEX "reroll_sessions_user_slug_idx" ON "reroll_sessions" USING btree ("user_id","slug");
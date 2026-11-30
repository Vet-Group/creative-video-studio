-- The storyboard video app (packages/core/src/storyboard.ts, apps/worker/src/storyboard.ts): one row per board with its 3 to 5 scenes in order and their image
-- and clip job ids; those are normal jobs (params.batch = image_batch for the images, id for the clips). A new table, so no existing table is locked.
CREATE TABLE "storyboards" (
	"id" text PRIMARY KEY NOT NULL,
	"image_batch" text NOT NULL,
	"user_id" text NOT NULL,
	"team_id" text NOT NULL,
	"store_id" text,
	"workspace_id" text NOT NULL,
	"product_asset_id" text,
	"product_name" text,
	"idea" text NOT NULL,
	"aspect" text NOT NULL,
	"model_id" text NOT NULL,
	"duration_s" integer NOT NULL,
	"status" text DEFAULT 'writing' NOT NULL,
	"writing_scene" text,
	"status_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"scenes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"output_asset_id" text,
	"output_clip_ids" text[],
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rendered_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "storyboards_idea_check" CHECK (char_length("storyboards"."idea") between 1 and 500),
	CONSTRAINT "storyboards_aspect_check" CHECK ("storyboards"."aspect" in ('9:16', '1:1', '16:9')),
	CONSTRAINT "storyboards_status_check" CHECK ("storyboards"."status" in ('writing', 'draft', 'rendering', 'joining', 'succeeded', 'failed')),
	CONSTRAINT "storyboards_scenes_check" CHECK (jsonb_typeof("storyboards"."scenes") = 'array' and jsonb_array_length("storyboards"."scenes") <= 5)
);
--> statement-breakpoint
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_product_asset_id_assets_id_fk" FOREIGN KEY ("product_asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_output_asset_id_assets_id_fk" FOREIGN KEY ("output_asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "storyboards_user_id_created_at_idx" ON "storyboards" USING btree ("user_id","created_at");
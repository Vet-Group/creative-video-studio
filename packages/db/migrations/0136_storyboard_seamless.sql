-- The storyboard's seamless video (owner decision 2026-12-01, apps/web/src/app/api/storyboards/[id]/seamless): one Kling 4.0 job makes the whole video from every scene's still,
-- 3 s a scene, instead of a clip per scene joined. The board keeps that job's id; a nullable column, so no row is rewritten.
ALTER TABLE "storyboards" ADD COLUMN "seamless_job_id" text;--> statement-breakpoint
-- Its one model row, listing only the 'storyboard' feature, so no other app offers it. Kling 4.0 image-to-video (schema read 2026-12-01 from
-- https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=kling/v4/image-to-video): start_image_url, middle_image_urls (at most 8), end_image_url and multi_prompt, one shot per scene
-- whose durations add up to the video's (3 to 30 s); no ratio field (the output follows the frames) and no audio switch. The owner's paid call of 2026-12-01 made 12 s at 724x1284 with AAC
-- sound from four 9:16 stills at resolution 720p, billed $0.157 a second. The app takes 3 to 5 scenes, so 9, 12 or 15 s and 3 to 5 images; the prompt is the scenes' motions, one a line.
INSERT INTO "model_configs" ("id", "provider", "endpoint", "label", "kind", "features", "ratios", "durations_sec", "max_images", "max_prompt_chars", "output_resolution", "usd_per_second", "sources", "enabled") VALUES
	('kling-4.0-seamless', 'fal', 'kling/v4/image-to-video', 'Kling 4.0 Seamless', 'video', ARRAY['storyboard']::text[], ARRAY['9:16', '1:1', '16:9']::text[], ARRAY[9, 12, 15]::integer[], 5, 5000, '720p', 0.157,
	jsonb_build_object(
		'ratios', jsonb_build_object('url', 'https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=kling/v4/image-to-video', 'readAt', '2026-12-01'),
		'durationsSec', jsonb_build_object('url', 'https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=kling/v4/image-to-video', 'readAt', '2026-12-01'),
		'maxImages', jsonb_build_object('url', 'https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=kling/v4/image-to-video', 'readAt', '2026-12-01'),
		'outputResolution', jsonb_build_object('url', 'https://fal.ai/models/kling/v4/image-to-video', 'readAt', '2026-12-01'),
		'usdPerSecond', jsonb_build_object('url', 'https://fal.ai/models/kling/v4/image-to-video', 'readAt', '2026-12-01')),
	true)
ON CONFLICT ("id") DO NOTHING;

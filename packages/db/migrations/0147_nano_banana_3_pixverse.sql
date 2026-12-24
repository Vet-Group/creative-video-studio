-- Nano Banana 3 (Vertex and fal) and PixVerse V7 (fal), each disabled: an Admin enables it after a canary (docs/ops/adding-a-model.md). Pages read on 2026-12-24.
-- Nano Banana 3: Google's follow-up of 2.1 at 2.1's prices. Vertex (https://cloud.google.com/vertex-ai/generative-ai/pricing): 1,120 tokens ($0.034) at 1K, 1,680 ($0.05) at 2K, 1,120 an input
-- image, all at 2.1's rates; fal bills 2.1's token rates too (https://fal.ai/models/google/nano-banana-3/edit), so its row stores 2.1's price per image. Both take 2.1's ratios, 14 images and the thinking levels
-- minimal, medium and high; the price per level is 2.1's estimate (0039). fal is the dearer of the two, but twin_of stays empty: Settings has no switch
-- for a twin, and each row needs its own canary first; a later migration pairs them. Only Image Generation offers it until its results are seen; the apps come after.
INSERT INTO "model_configs" ("id", "provider", "endpoint", "label", "kind", "features", "ratios", "thinking_levels", "durations_sec", "max_images", "max_prompt_chars", "image_prices", "thinking_prices", "sources")
SELECT v.id, v.provider, v.endpoint, 'Nano Banana 3', 'image', ARRAY['image']::text[],
	ARRAY['auto', '1:1', '9:16', '16:9', '3:4', '4:3', '2:3', '3:2', '4:5', '5:4', '21:9', '4:1', '1:4', '8:1', '1:8']::text[], ARRAY['minimal', 'medium', 'high']::text[], ARRAY[]::integer[], 14, 50000,
	v.prices -> 'minimal', v.prices,
	jsonb_build_object(
		'ratios', jsonb_build_object('url', v.specs, 'readAt', '2026-12-24'),
		'maxImages', jsonb_build_object('url', v.specs, 'readAt', '2026-12-24'),
		'thinkingLevels', jsonb_build_object('url', v.levels, 'readAt', '2026-12-24'),
		'imagePrices', jsonb_build_object('url', v.page, 'readAt', '2026-12-24'))
FROM (VALUES
	('nano-banana-3-vertex', 'vertex', 'gemini-nano-banana-3',
		'{"minimal":{"1K":"0.034","2K":"0.05"},"medium":{"1K":"0.0402","2K":"0.0531"},"high":{"1K":"0.0525","2K":"0.0656"}}'::jsonb,
		'https://docs.cloud.google.com/gemini/platform/models/gemini/nano-banana-3', 'https://docs.cloud.google.com/gemini/platform/models/guides/gemini-nano-banana-3',
		'https://cloud.google.com/vertex-ai/generative-ai/pricing'),
	('nano-banana-3', 'fal', 'google/nano-banana-3/edit',
		'{"minimal":{"1K":"0.04","2K":"0.059"},"medium":{"1K":"0.0473","2K":"0.0627"},"high":{"1K":"0.0618","2K":"0.0774"}}'::jsonb,
		'https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=google/nano-banana-3/edit', 'https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=google/nano-banana-3/edit',
		'https://fal.ai/models/google/nano-banana-3/edit')
) AS v(id, provider, endpoint, prices, specs, levels, page)
ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
-- PixVerse V7 image-to-video at 720p: $0.07104 a second, stored rounded up, sound included at no extra charge (AUDIO_USD_PER_SECOND). 3 to 60 s (the row offers up to 15, as the other models do),
-- one image that sets the clip's shape, so the worker crops it to the ratio; no end frame; prompt up to 20,000 characters.
INSERT INTO "model_configs" ("id", "provider", "endpoint", "label", "kind", "features", "ratios", "durations_sec", "max_images", "max_prompt_chars", "output_resolution", "usd_per_second", "sources")
SELECT 'pixverse-v7', 'fal', 'pixverse/v7/image-to-video', 'PixVerse V7', 'video', ARRAY['video']::text[], ARRAY['9:16', '1:1', '16:9']::text[],
	ARRAY[3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]::integer[], 1, 20000, '720p', 0.0711,
	(SELECT jsonb_object_agg(k, jsonb_build_object('url', 'https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=pixverse/v7/image-to-video', 'readAt', '2026-12-24'))
		FROM unnest(ARRAY['ratios', 'durationsSec', 'maxImages', 'maxPromptChars', 'outputResolution']) AS k)
	|| jsonb_build_object('usdPerSecond', jsonb_build_object('url', 'https://fal.ai/models/pixverse/v7/image-to-video', 'readAt', '2026-12-24'))
ON CONFLICT ("id") DO NOTHING;

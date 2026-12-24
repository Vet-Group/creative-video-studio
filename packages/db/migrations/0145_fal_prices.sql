-- fal prices that changed, read on https://fal.ai/models/<endpoint> on 2026-12-24. Each row changes only while it still holds the price this app stored, so a price set since then stays.
-- Jobs already booked keep their cost: cost_entries holds amounts, not rates.
-- Seedance 2.0 on fal, 720p: $0.014 per 1,000 tokens (was $0.0168), "roughly $0.3024/second", for image-to-video and reference-to-video alike. The sound and reference video prices are
-- AUDIO_USD_PER_SECOND and VIDEO_REF_USD in core/models.ts.
UPDATE "model_configs" SET "usd_per_second" = 0.3024, "sources" = jsonb_set("sources", '{usdPerSecond}', jsonb_build_object('url', 'https://fal.ai/models/' || "endpoint", 'readAt', '2026-12-24')), "updated_at" = now()
WHERE ("id" = 'seedance-2.0' AND "usd_per_second" = 0.3034) OR ("id" = 'seedance-2.0-reference' AND "usd_per_second" = 0.37);--> statement-breakpoint
-- Kling O3 Edit Standard: "For every second of video you generated, you will be charged $0.126" (was $0.14).
UPDATE "model_configs" SET "usd_per_second" = 0.126, "sources" = jsonb_set("sources", '{usdPerSecond}', jsonb_build_object('url', 'https://fal.ai/models/' || "endpoint", 'readAt', '2026-12-24')), "updated_at" = now()
WHERE "id" = 'kling-o3-edit-standard' AND "usd_per_second" = 0.14;--> statement-breakpoint
-- Seedream 5.5 Edit at 2K: $0.0525 for the picture plus $0.012 per input image; the row stores the price with one input image, as its 1K price ($0.03 + $0.012) already does.
UPDATE "model_configs" SET "image_prices" = jsonb_set("image_prices", '{2K}', '"0.0645"'), "sources" = jsonb_set("sources", '{imagePrices}', jsonb_build_object('url', 'https://fal.ai/models/' || "endpoint", 'readAt', '2026-12-24')), "updated_at" = now()
WHERE "id" = 'seedream-5.5' AND "image_prices" ->> '2K' = '0.0525';

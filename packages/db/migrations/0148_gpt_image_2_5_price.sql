-- GPT Image 2.5 Flare and Sunburst on fal carried $0.21, the price of a square 1K picture at quality "max", which the app never sends. The app sends "high": $0.05268 for the largest 1K
-- picture, plus up to $0.012 for one reference image and about $0.0003 for a prompt (https://fal.ai/models/openai/gpt-image-2.5/flare/edit, same table for sunburst, read 2026-12-24).
-- The other qualities a job can name are QUALITY_PRICES in core/models.ts, further reference images EXTRA_INPUT_IMAGE_USD. A price set since then stays.
UPDATE "model_configs" SET "image_prices" = '{"1K":"0.065"}'::jsonb, "sources" = jsonb_set("sources", '{imagePrices}', jsonb_build_object('url', 'https://fal.ai/models/' || "endpoint", 'readAt', '2026-12-24')), "updated_at" = now()
WHERE "id" IN ('gpt-image-2.5-flare', 'gpt-image-2.5-sunburst') AND "image_prices" = '{"1K":"0.21"}'::jsonb;

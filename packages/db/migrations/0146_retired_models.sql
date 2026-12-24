-- Models their provider has retired, read on 2026-12-24.
-- Topaz Upscale on fal: "This model will be removed on January 16, 2027. Migrate to Topaz Upscale Image Precision" (https://fal.ai/models/fal-ai/topaz/upscale/image). Precision takes
-- the same fields (image_url, upscale_factor 1 to 4, model "Standard V2") and returns the same image, at the same $0.08 up to 24 megapixels, so the row keeps its id, history and switch.
UPDATE "model_configs" SET "endpoint" = 'topaz/upscale/image/precision', "updated_at" = now(), "sources" = "sources"
	|| jsonb_build_object('imagePrices', coalesce("sources" -> 'imagePrices', '{}'::jsonb) || jsonb_build_object('url', 'https://fal.ai/models/topaz/upscale/image/precision', 'readAt', '2026-12-24'))
	|| jsonb_build_object('ratios', jsonb_build_object('url', 'https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=topaz/upscale/image/precision', 'readAt', '2026-12-24'))
WHERE "id" = 'topaz-upscale';--> statement-breakpoint
-- Switched off, not deleted, since jobs name them. Seedance 1.5 Pro on fal: "This model was removed on November 11, 2026. API requests are no longer supported." Its schema page says requests
-- run on MiniMax H3 Max Turbo instead, another model than the picker names (https://fal.ai/models/fal-ai/bytedance/seedance/v1.5/pro/image-to-video). Seedance 1.0 Pro on fal: "This endpoint is deprecated. This model is no longer supported." (BytePlus still serves
-- 1.0 Pro: seedance-1.0-pro-byteplus is not touched.) Imagen Product Recontext on Vertex: a discontinued preview (https://docs.cloud.google.com/vertex-ai/generative-ai/docs/release-notes).
UPDATE "model_configs" SET "enabled" = false, "updated_at" = now() WHERE "id" IN ('seedance-1.5-pro', 'seedance-1.0-pro', 'product-recontext-vertex');

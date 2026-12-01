-- The listing set's "keep the product exactly" way (2026-12-01): Bria Background Replace (0009) keeps the product's own pixels and draws only a new scene around it,
-- so the print, text and logo cannot be redrawn. The listing set offers it beside the Nano Banana rows (0117) for the shots that do not redraw the product
-- (apps/web/src/lib/apps.ts LISTING_SHOTS). The row is not enabled or repriced here.
UPDATE "model_configs" SET "features" = array_append("features", 'listing_set') WHERE "id" = 'bria-background-replace' AND NOT ('listing_set' = ANY("features"));

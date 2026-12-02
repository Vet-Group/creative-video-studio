-- Paint-to-fix with a reference (owner pick 2026-12-02): the area fix takes an optional third image, the right design or product, after the photo and its mask. With one, the worker
-- redraws the painted area on fal's Seedream 4.5 Edit from a crop around it and pastes the crop back through the mask (apps/worker/src/area-ref.ts); without one, Bria GenFill as before.
-- Both bill a flat $0.04 a picture, so the row's price stands; it only takes three images now.
UPDATE "model_configs" SET "max_images" = 3 WHERE "id" = 'bria-genfill' AND "max_images" = 2;

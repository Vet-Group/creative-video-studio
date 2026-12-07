-- One shared store key with VET ERP (owner decision, 2026-12-07): ERP's store code, set by an Admin or ERP's service. Only adds; no store is
-- renamed, removed or re-created, and a store with no code stays as it was (not linked to ERP).
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "erp_code" text;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stores_erp_code_unique') THEN
    ALTER TABLE "stores" ADD CONSTRAINT "stores_erp_code_unique" UNIQUE("erp_code");
  END IF;
END $$;

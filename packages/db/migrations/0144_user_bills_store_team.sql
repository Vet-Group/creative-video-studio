-- VET ERP's service member (owner decision, 2026-12-08): from the moment an Admin sets it, a row of this user is billed to the team of the row's
-- store (when that team is billed), not to the user's own team. Only adds a nullable column; no user gets it from a migration, and rows of a job
-- started before it stay where they were billed.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "bills_store_team_from" timestamp with time zone;

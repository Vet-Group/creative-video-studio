-- A read-only agent connection (owner decision 2026-11-29): a token or OAuth connection made with the read-only box ticked may only read; lib/agent-access.ts
-- refuses its every write with read_only. Existing connections stay full (false).
ALTER TABLE "api_tokens" ADD COLUMN "read_only" boolean DEFAULT false NOT NULL;

-- Votes on changelog entries (owner pick 2026-12-04): a member marks an entry on /changelog helpful (1) or not (-1), once per entry, and Admins see the counts. An entry is keyed by its `at` (lib/changelog.ts), as the seen state is.
CREATE TABLE "changelog_votes" (
	"user_id" text NOT NULL,
	"entry_at" text NOT NULL,
	"vote" smallint NOT NULL,
	"voted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "changelog_votes_user_id_entry_at_pk" PRIMARY KEY("user_id","entry_at"),
	CONSTRAINT "changelog_votes_vote_check" CHECK ("changelog_votes"."vote" in (-1, 1)),
	CONSTRAINT "changelog_votes_entry_at_check" CHECK (char_length("changelog_votes"."entry_at") between 1 and 40)
);
--> statement-breakpoint
ALTER TABLE "changelog_votes" ADD CONSTRAINT "changelog_votes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
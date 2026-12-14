# ERP Video administration

The ERP Video bridge may use a separate Video Studio admin PAT for the company workspace. Ordinary ERP Video traffic continues to use the member credential. Provision the dedicated service actor with the reserved immutable user ID `svc_erp_video_admin_bridge`, a company membership and no interactive sign-in method. Video rejects ordinary sessions and unconfigured or retired PATs for this ID. Never assign this ID to an existing account. Keep its PAT and signing key separate from the member PAT, and restrict the environment and credential files to the Video service and its bridge.

Configure Video Studio with the following values before enabling the bridge route:

- `CVS_ERP_ADMIN_BRIDGE_TOKEN_ID`: that PAT's 12-character public ID.
- `CVS_ERP_ADMIN_BRIDGE_KEY`: 32 random bytes encoded as 64 lowercase hexadecimal characters.

The bridge must check the verified ERP token's administrative grant and the unrestricted store scope before using this PAT. A seller or restricted caller receives 403. Strip any inbound proof header. Compute SHA-256 of the received request body bytes (empty for GET), then HMAC-SHA-256 over the UTF-8 expiry context joined with newlines: Unix timestamp in seconds, base64url ERP user ID, uppercase HTTP method, upstream path plus query, lowercase hexadecimal body SHA-256. Set `x-cvs-erp-admin` to timestamp, base64url user ID and lowercase hexadecimal MAC separated by single spaces. Native accepts timestamps within 60 seconds. Keep the entire upstream path and order of query fields unchanged.

The token is limited to the methods in `erp-admin-bridge.ts` for apps, teams, saved example marks and job store assignment. Existing one-time Video agent confirm applies to every write and is bound to the verified ERP actor. Video adds the verified ERP actor to the associated `agent.read` or `agent.request` audit record along with the dedicated native actor and path. User/token management, creation jobs and MCP are outside this credential's scope. Keep the old application release and the member bridge before rollout, then verify seller denial, a signed admin read, and one allowed confirmed write on a test object. To roll back, revoke the dedicated PAT first, restore the previous bridge and app release, and remove the dedicated secret configuration. Preserve the audit records.

## Admin writes from Seller (ERP item 80)

Besides the reads, the token may make exactly four admin writes, each with a fixed set of body fields that `erpAdminActor` checks before the HMAC (an unknown field, an empty or non-object body is a 403): `PUT /api/admin/settings` (the caps, feature caps and model switches only, never the Vertex accounts or the BytePlus pack), `POST /api/admin/costs/adjustments` (`month`, `usd`, `note`), `POST /api/admin/billing/close` (`month`; Video mails the Lark recipients) and `PATCH /api/admin/feedback/{id}` (`status`, `adminNote`). Reopening a month, invoices, rates, workspaces, impersonation and every `/api/admin/users` route stay closed: users are in `DENY_ALL` and their handlers call better-auth with the caller's cookie, which a PAT does not have. Each write goes through the one-time agent confirm like every other agent write, and the ERP actor is on the `agent.request` audit record. ERP shows its own confirm card (old to new) before it sends anything.

Background Changer stock metadata is available through the existing member credential at `GET /api/recipes?stock=background`. It returns existing sample groups and names. The images use the existing authenticated `GET /api/samples/{name}` route, immediately usable as stock in the native Background Changer. ERP only needs to proxy the background scene filenames for that picker.

## Verify the development bridge before rollout

Use an isolated development Video database and a dedicated PAT created for that database.
Install the ERP bridge's dev Video drop-in with two root-owned mode 0600 regular
credential files. The installer refuses symlinks, dangling symlinks and a partial pair
before installing files. Verify the running systemd unit loads both credential names,
then use an ERP session to read an admin route and make a confirmed change on a dev
object. Check the new value, each side's audit and seller denial. Keep the PAT value
and signature key out of logs and reports.

For ERP job store changes, retry the original request with the same key after a
response is lost. A completed key replays its answer even if a later assignment
changed the store. An unconfirmed assignment reserves the job for recovery until
Video and the ERP ledger agree.

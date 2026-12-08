# ERP Video administration

The ERP Video bridge may use a separate Video Studio admin PAT for the company workspace. Ordinary ERP Video traffic continues to use the member credential. The dedicated service actor should have a company membership and no interactive sign-in method. Keep its PAT and signing key separate from the member PAT, and restrict the environment and credential files to the Video service and its bridge.

Configure Video Studio with the following values before enabling the bridge route:

- `CVS_ERP_ADMIN_BRIDGE_USER_ID`: the dedicated native admin account ID.
- `CVS_ERP_ADMIN_BRIDGE_TOKEN_ID`: that PAT's 12-character public ID.
- `CVS_ERP_ADMIN_BRIDGE_KEY`: 32 random bytes encoded as 64 lowercase hexadecimal characters.

The bridge must check the verified ERP token's administrative grant and the unrestricted store scope before using this PAT. A seller or restricted caller receives 403. Strip any inbound proof header. Compute SHA-256 of the received request body bytes (empty for GET), then HMAC-SHA-256 over the UTF-8 expiry context joined with newlines: Unix timestamp in seconds, base64url ERP user ID, uppercase HTTP method, upstream path plus query, lowercase hexadecimal body SHA-256. Set `x-cvs-erp-admin` to timestamp, base64url user ID and lowercase hexadecimal MAC separated by single spaces. Native accepts timestamps within 60 seconds. Keep the entire upstream path and order of query fields unchanged.

The token is limited to the methods in `erp-admin-bridge.ts` for apps, teams, saved example marks and job store assignment. Existing one-time Video agent confirm applies to every write. Video adds the verified ERP actor to the associated `agent.read` or `agent.request` audit record along with the dedicated native actor and path. User/token management, creation jobs and MCP are outside this credential's scope. Keep the old application release and the member bridge before rollout, then verify seller denial, a signed admin read, and one allowed confirmed write on a test object. To roll back, revoke the dedicated PAT first, restore the previous bridge and app release, and remove the dedicated secret configuration. Preserve the audit records.

Background Changer stock metadata is available through the existing member credential at `GET /api/recipes?stock=background`. It returns existing sample groups and names. The images use the existing authenticated `GET /api/samples/{name}` route, immediately usable as stock in the native Background Changer. ERP only needs to proxy the background scene filenames for that picker.
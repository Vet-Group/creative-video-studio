# ERP personal Video workspace

The ERP bridge uses a separate member PAT for jobs without an ERP store. Create a
dedicated Video workspace (`ws_erp_personal_video`) and a dedicated service user
(`svc_erp_personal_video`) with no interactive login.
Give the service user a workspace membership and a PAT for that workspace. Keep
this workspace limited to that service user. Keep the service user visible in its
own Video library by leaving its `system` flag off.

Set `CVS_ERP_PERSONAL_TOKEN_ID` to the service PAT ID in the Video web
deployment. The ERP bridge uses `GET /api/erp/personal` with this PAT before
routing requests. The check rejects the company workspace, any other credential
or workspace, and any extra workspace membership. Frappe enforces per-person
ownership and group grants within the workspace. Video enforces access at the
workspace boundary. The bridge keeps separate PATs for the company and personal
workspaces.

With the optional `ids` filter on `GET /api/jobs` and `GET /api/library`, Video
intersects those IDs with the route's existing visibility rules before selecting
a page. The Library scopes its facets and unmarked count to the same ID set.
Clients can require the `X-CVS-Job-Filter: 1` response header before using those
rows. An empty list selects no rows.

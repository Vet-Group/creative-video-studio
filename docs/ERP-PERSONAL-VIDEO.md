# ERP personal Video workspace

Run the provision command once against Video Studio's database from the deployed
source, using the same environment as the Video web service:

```sh
pnpm --filter @cvs/web exec tsx scripts/provision-erp-personal.ts --out /path/to/new-personal-video.env
```

The script creates the reserved workspace `ws_erp_personal_video` and member
`svc_erp_personal_video` or verifies their existing settings. It refuses a
conflicting user, login, role, workspace membership or active credential. It
writes the PAT to a new mode 0600 file and prints only its public ID. Add the PAT
as `VIDEO_PERSONAL_API_TOKEN` in the ERP bridge credential file. Set
`CVS_ERP_PERSONAL_TOKEN_ID` to the printed ID in the Video web deployment.
Leave the company's ERP bridge credential as configured.

The ERP bridge calls `GET /api/erp/personal` with the PAT before routing each
personal request. Video accepts that connection only while the reserved account
and workspace both have member roles, the account has no system flag, the PAT
has write access, and the workspace has no other member. Browser sessions and
other PATs or OAuth connections cannot select that workspace. Frappe checks
ownership and team grants within the workspace. Video enforces access at the
workspace boundary. The native Usage adoption and Costs by-person reports leave
the service account out. The administrative total in the all-accounts Costs view
still includes the workspace's provider costs. ERP attributes those jobs and the
user-level budget to the individual Seller.

Each ERP environment (dev, prod) has its own bridge, so it gets its own PAT for
the same reserved account and workspace. Run the command again with `--add`,
`--label prod` and a fresh output path, then append the printed ID to
`CVS_ERP_PERSONAL_TOKEN_ID`, separated by a comma (`<dev id>,<prod id>`). Each
listed PAT passes the same checks; revoke one with `--revoke` and remove its ID
without touching the other. Every environment lists only the jobs its own ERP
ledger names (the `ids` filter below).

To rotate the PAT, run the provision command with `--rotate` and a fresh output
path. Update the web PAT ID and bridge credential together. Check the readiness
route, then run the command with `--revoke <previous PAT ID>` to revoke the
retired credential. To roll back routing, switch off the ERP personal Video flag
and revoke its PAT. Leave the workspace, jobs and assets for a future rollout.

With the optional `ids` filter on `GET /api/jobs` and `GET /api/library`, Video
intersects those IDs with the route's existing visibility rules before selecting
a page. The Library scopes its facets and unmarked count to the same ID set.
Clients can require the `X-CVS-Job-Filter: 1` response header before using those
rows. An empty list selects no rows.

For reconciliation, the ERP job service can request
`GET /api/jobs?mine=1&personal=1&settle=1&ids=…` through the bridge. The
bridge checks the IDs against ERP spend records and requires the
`X-CVS-Job-Settlement: 1` response header. The response contains only job IDs
and their final ledger amounts, including clips that have been deleted.

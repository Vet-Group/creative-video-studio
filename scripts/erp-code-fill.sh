#!/usr/bin/env bash
# Fill stores.erp_code from VET ERP dev's store map (owner decision, 2026-12-07). Preview unless --apply. Back the database up first.
#   DATABASE_URL=postgres://.../cvs_real scripts/erp-code-fill.sh            preview
#   DATABASE_URL=postgres://.../cvs_real scripts/erp-code-fill.sh --apply    set
#   ERP_MAP=map.json ... scripts/erp-code-fill.sh                             a map written elsewhere (e.g. from ERP prod), instead of ERP dev
# The map: ERP's VET Sales Store Profile (store, video_store_id, pod_store_id), with site_config vet_sales_identity.store_ids.video on top
# (the same order ERP's claims use, vet_sales/tools/identity.py store_id). ERP_DIR (default ~/erp), ERP_SITE (default vet.localhost).
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DATABASE_URL:?set DATABASE_URL to the Video database}"
map="${ERP_MAP:-}"
if [ -z "$map" ]; then
  erp="${ERP_DIR:-$HOME/erp}" site="${ERP_SITE:-vet.localhost}"
  map="$(mktemp)"; trap 'rm -f "$map"' EXIT
  profiles="$("$erp/scripts/dev.sh" bench --site "$site" execute frappe.get_all \
    --kwargs '{"doctype":"VET Sales Store Profile","fields":["store","pod_store_id","video_store_id"],"limit_page_length":0}' </dev/null | tail -1)"
  conf="$("$erp/scripts/dev.sh" bench --site "$site" execute vet_mkt_sale.vet_sales.tools.identity.conf </dev/null | tail -1)"
  PROFILES="$profiles" CONF="$conf" python3 - > "$map" <<'PY'
import json, os
profiles = json.loads(os.environ["PROFILES"])
over = ((json.loads(os.environ["CONF"]) or {}).get("store_ids") or {}).get("video") or {}
print(json.dumps([{"code": p["store"], "video_store_id": over.get(p["store"]) or p.get("video_store_id"), "pod_store_id": p.get("pod_store_id")} for p in profiles]))
PY
fi
export NVM_DIR="$HOME/.nvm"; [ -s "$NVM_DIR/nvm.sh" ] && { . "$NVM_DIR/nvm.sh" >/dev/null; nvm use 24 >/dev/null; }
node packages/db/scripts/erp-code-fill.ts --map "$map" "$@"

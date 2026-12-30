#!/usr/bin/env bash
# Weekly drill: restore the newest backup into a throw-away database, check the main tables have rows, drop it. The live database is not touched.
#   sudo -u jaadu bash -c 'set -a; . /etc/jaadu/backup.env; bash /opt/jaadu-diet-crm/scripts/verify_backup_restore.sh'
set -euo pipefail
BACKUP_BUCKET="${BACKUP_BUCKET:?BACKUP_BUCKET is not set - see /etc/jaadu/backup.env}"
LIVE_DB="${DB_NAME:-jaadu}"
SCRATCH="jaadu_restore_verify"
[[ "$SCRATCH" != "$LIVE_DB" ]] || { echo "Refusing: the scratch name is the live database" >&2; exit 1; }
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"; dropdb --if-exists "$SCRATCH"' EXIT

LATEST=$(gcloud storage ls "$BACKUP_BUCKET/jaadu-*.dump" | sort | tail -1)
[[ -n "$LATEST" ]] || { echo "FAIL: no backup found" >&2; exit 1; }
gcloud storage cp "$LATEST" "$WORK/latest.dump" --quiet
dropdb --if-exists "$SCRATCH"; createdb "$SCRATCH"
pg_restore --no-owner --no-acl -d "$SCRATCH" "$WORK/latest.dump" 2>&1 | tail -3 || true

fail=0
for t in orders_master order_status_events lead_call_log agents schema_migrations; do
  live=$(psql -d "$LIVE_DB" -tAc "SELECT COUNT(*) FROM $t"); copy=$(psql -d "$SCRATCH" -tAc "SELECT COUNT(*) FROM $t" || echo 0)
  echo "$t: restored $copy, live $live"
  [[ "$copy" -gt 0 && $((copy * 100)) -ge $((live * 90)) ]] || fail=1
done
[[ $fail == 0 ]] && echo "PASS: $LATEST restores" || { echo "FAIL: restored counts are too low" >&2; exit 1; }

#!/usr/bin/env bash
# Restore the newest backup into a scratch database and check it is usable.
#
#   sudo -u jaadu bash /opt/jaadu-diet-crm/deploy/scripts/restore-test.sh
#
# A backup nobody has restored is not a backup. Run this once before the cutover
# and once a quarter afterwards. It never touches the live database.

set -euo pipefail

BACKUP_BUCKET="${BACKUP_BUCKET:?BACKUP_BUCKET is not set - see /etc/jaadu/backup.env}"
SCRATCH_DB="${SCRATCH_DB:-jaadu_restore_test}"
WORK_DIR=$(mktemp -d)
trap 'rm -rf "$WORK_DIR"' EXIT

log() { printf '\n\033[1;32m==>\033[0m %s\n' "$*"; }

log "Newest backup in $BACKUP_BUCKET"
LATEST=$(gcloud storage ls "$BACKUP_BUCKET/jaadu-*.dump" | sort | tail -1)
[[ -n "$LATEST" ]] || { echo "No backups found. That is the finding." >&2; exit 1; }
echo "    $LATEST"

log "Downloading"
gcloud storage cp "$LATEST" "$WORK_DIR/latest.dump" --quiet

log "Restoring into $SCRATCH_DB (dropping any previous copy)"
dropdb --if-exists "$SCRATCH_DB"
createdb "$SCRATCH_DB"
# Errors are expected and harmless on a fresh database (ownership, extensions).
pg_restore --no-owner --no-acl -d "$SCRATCH_DB" "$WORK_DIR/latest.dump" 2>&1 | tail -5 || true

log "What came back"
psql -d "$SCRATCH_DB" -c "
  SELECT 'orders_master' AS t, COUNT(*) FROM orders_master
  UNION ALL SELECT 'order_status_events', COUNT(*) FROM order_status_events
  UNION ALL SELECT 'lead_call_log', COUNT(*) FROM lead_call_log
  UNION ALL SELECT 'wa_messages', COUNT(*) FROM wa_messages;"

log "Newest order in the restored copy"
psql -d "$SCRATCH_DB" -tAc \
  "SELECT MAX(COALESCE(shopify_created_at, created_at)) FROM orders_master;"

log "Migrations recorded"
# The column is `name`, not `filename` (see migrate.js). Getting this wrong made
# a healthy restore report "no schema_migrations table - check the restore".
psql -d "$SCRATCH_DB" -tAc \
  "SELECT COUNT(*) || ' applied, newest: ' || MAX(name) FROM schema_migrations;" \
  2>/dev/null || echo "    (could not read schema_migrations - check the restore)"

cat <<NOTE

  Restore test finished against $SCRATCH_DB.

  Judge it on three things:
    - the counts above are close to production
    - the newest order is from the night the backup ran
    - the migration count matches what migrate.js reports live

  Drop the scratch copy when you are satisfied:
    dropdb $SCRATCH_DB

NOTE

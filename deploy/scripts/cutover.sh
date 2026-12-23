#!/usr/bin/env bash
# THE CUTOVER. Moves the CRM from Railway to this VM for real.
#
#   sudo bash /opt/jaadu-diet-crm/deploy/scripts/cutover.sh --check   # safe, changes nothing
#   sudo bash /opt/jaadu-diet-crm/deploy/scripts/cutover.sh --go      # does it
#
# Before --go: stop the Railway WORKER so no cron job writes mid-dump.
# After it finishes: re-point the four webhooks, one at a time.
#
# Why a script and not a list of commands: the dangerous step is not the restore,
# it is FORGETTING to remove /etc/jaadu/override.env. Leave it and the CRM runs
# against the throwaway practice database with WhatsApp and IVR switched off -
# looking perfectly healthy while confirming nothing and messaging no one.

set -euo pipefail

APP_DIR=/opt/jaadu-diet-crm
APP_USER=jaadu
DB=jaadu
OVERRIDE=/etc/jaadu/override.env
RAILWAY_URL_FILE="$APP_DIR/.railway-url"
DUMP=/var/tmp/cutover-$(date -u +%Y%m%dT%H%M%SZ).dump

log()  { printf '\n\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

MODE="${1:---check}"
[[ $EUID -eq 0 ]] || die "Run with sudo."
[[ -f "$RAILWAY_URL_FILE" ]] || die "No $RAILWAY_URL_FILE"
RAILWAY=$(cat "$RAILWAY_URL_FILE")

counts() {  # $1 = psql target. Runs psql as the app user itself: a shell
            # function cannot be handed to `sudo -u`, which is how the first
            # pre-flight run failed with "counts: command not found".
  sudo -u "$APP_USER" psql "$1" -tAF, -c "
    SELECT 'orders_master', COUNT(*) FROM orders_master
    UNION ALL SELECT 'order_status_events', COUNT(*) FROM order_status_events
    UNION ALL SELECT 'lead_call_log', COUNT(*) FROM lead_call_log
    UNION ALL SELECT 'wa_messages', COUNT(*) FROM wa_messages
    UNION ALL SELECT 'shipment_tracking', COUNT(*) FROM shipment_tracking
    ORDER BY 1"
}

# ------------------------------------------------------------------ pre-flight
log "Pre-flight"
sudo -u "$APP_USER" psql "$RAILWAY" -tAc "SELECT 1" >/dev/null || die "Cannot reach Railway."
echo "    Railway reachable"
sudo -u "$APP_USER" psql -d postgres -tAc "SELECT 1" >/dev/null || die "Local Postgres not reachable."
echo "    local PostgreSQL $(sudo -u "$APP_USER" psql -tAc 'SHOW server_version' | tr -d ' ') ready"
FREE_MB=$(df -Pm /var/tmp | awk 'NR==2{print $4}')
(( FREE_MB > 2000 )) || die "Only ${FREE_MB} MB free on /var/tmp."
echo "    ${FREE_MB} MB free for the dump"
for u in jaadu-web jaadu-worker jaadu-backup.timer; do
  systemctl list-unit-files "$u"* >/dev/null 2>&1 || die "$u is not installed."
done
echo "    systemd units present"
[[ -f "$OVERRIDE" ]] && warn "override still present (expected before cutover): $OVERRIDE"

if [[ "$MODE" == "--check" ]]; then
  log "Row counts on Railway right now"
  counts "$RAILWAY" | sed 's/^/    /'
  log "Nothing was changed. Re-run with --go when the Railway worker is stopped."
  exit 0
fi

[[ "$MODE" == "--go" ]] || die "Use --check or --go."

warn "This replaces the $DB database and points the CRM at real data."
warn "The Railway WORKER must already be stopped."
read -r -p "Type GO to continue: " CONFIRM
[[ "$CONFIRM" == "GO" ]] || die "Aborted."

# ------------------------------------------------------------------ dump
log "Dumping Railway (read-only; Railway keeps serving)"
sudo -u "$APP_USER" pg_dump -Fc --no-owner --no-acl -d "$RAILWAY" -f "$DUMP"
SIZE=$(stat -c %s "$DUMP")
(( SIZE > 10485760 )) || die "Dump is only $(numfmt --to=iec "$SIZE") - far too small. Stopping."
echo "    $(numfmt --to=iec "$SIZE")"

log "Row counts on Railway at dump time"
counts "$RAILWAY" > /var/tmp/cutover-railway-counts.txt
sed 's/^/    /' /var/tmp/cutover-railway-counts.txt

# ------------------------------------------------------------------ restore
log "Stopping the app before swapping its database"
systemctl stop jaadu-web jaadu-worker 2>/dev/null || true

log "Rebuilding $DB from the dump"
sudo -u "$APP_USER" dropdb --if-exists "$DB"
sudo -u "$APP_USER" createdb "$DB"
sudo -u "$APP_USER" pg_restore --no-owner --no-acl -d "$DB" "$DUMP" 2>&1 | tail -3 || true

log "Row counts here"
counts "postgres:///$DB?host=/var/run/postgresql" > /var/tmp/cutover-local-counts.txt
sed 's/^/    /' /var/tmp/cutover-local-counts.txt

if diff -q /var/tmp/cutover-railway-counts.txt /var/tmp/cutover-local-counts.txt >/dev/null; then
  echo "    counts match exactly"
else
  warn "Counts differ from Railway:"
  diff /var/tmp/cutover-railway-counts.txt /var/tmp/cutover-local-counts.txt | sed 's/^/      /' || true
  warn "A few extra rows on Railway are normal - orders arrive during the dump."
  warn "Large gaps are not."
  read -r -p "Type GO to accept and continue: " C2
  [[ "$C2" == "GO" ]] || die "Aborted. Nothing is live yet; Railway is untouched."
fi

# pg_restore leaves the planner with no statistics of its own. Autovacuum does
# catch up, but not before the call centre opens, so do it explicitly.
log "ANALYZE (pg_restore does not do this)"
sudo -u "$APP_USER" psql -d "$DB" -qc "ANALYZE"
echo "    done"

log "Migrations"
sudo -u "$APP_USER" env HOME="$APP_DIR" NODE_ENV=production \
  DATABASE_URL="postgres:///$DB?host=/var/run/postgresql" \
  bash -c "cd $APP_DIR && node migrate.js --apply" | sed 's/^/    /'

# ------------------------------------------------------------------ the switch
log "Removing the pre-cutover override - this is the step that must not be missed"
rm -f "$OVERRIDE"
rm -f /etc/systemd/system/jaadu-web.service.d/10-override.conf \
      /etc/systemd/system/jaadu-worker.service.d/10-override.conf
systemctl daemon-reload
echo "    WhatsApp and IVR are now live, and the app is on the real database"

log "Starting"
systemctl enable --now jaadu-web jaadu-worker jaadu-backup.timer >/dev/null 2>&1 || true
systemctl restart jaadu-web jaadu-worker
sleep 6

for u in jaadu-web jaadu-worker; do
  systemctl is-active --quiet "$u" && echo "    $u running" || { journalctl -u "$u" -n 20 --no-pager; die "$u failed."; }
done

log "Proving the running process really is on the real database"
PID=$(systemctl show -p MainPID --value jaadu-web)
PROC_DB=$(tr '\0' '\n' < "/proc/$PID/environ" | grep '^DATABASE_URL=' || true)
echo "    $PROC_DB"
[[ "$PROC_DB" == *"/$DB?"* ]] || die "Still not on $DB. Do NOT move the webhooks."
tr '\0' '\n' < "/proc/$PID/environ" | grep -E '^(WA_MODE|IVR_MODE)=' | sed 's/^/    /'

log "Health"
for i in $(seq 1 10); do
  curl -fsS --max-time 5 http://127.0.0.1:3000/health >/dev/null 2>&1 && { echo "    /health OK"; break; }
  sleep 2
done
curl -sS --max-time 10 -o /dev/null -w "    https://crm.jaadudiet.com/health -> %{http_code}\n" https://crm.jaadudiet.com/health || true

cat <<'NEXT'

  The CRM is live on this VM. Railway is still running and still receiving.

  Now move the webhooks, ONE AT A TIME, confirming each before the next:

    Shopify    -> https://crm.jaadudiet.com/webhook/shopify/order-created
    Razorpay   -> https://crm.jaadudiet.com/webhook/razorpay
    Shiprocket -> https://crm.jaadudiet.com/webhook/courier/status
    WhatsApp   -> https://crm.jaadudiet.com/api/wa/result  and  /api/wa/health

  Watch them arrive:
    journalctl -u jaadu-web -f | grep -i webhook

  THE ROLLBACK WINDOW CLOSES WITH THE FIRST WEBHOOK. Until then, rolling back is
  just pointing them back at Railway. After it, orders written here do not exist
  there.

  Then: stop Railway, but do not delete it for at least a week.
  Tonight: run one backup by hand and check the bucket.
    sudo systemctl start jaadu-backup && journalctl -u jaadu-backup -n 20

NEXT

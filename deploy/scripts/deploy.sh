#!/usr/bin/env bash
# Deploy the current main branch: fetch, install, migrate, restart.
#
#   sudo bash /opt/jaadu-diet-crm/deploy/scripts/deploy.sh
#
# Both processes restart from the same checkout, so the web service can never
# serve older code than the worker. That exact drift cost an hour on 18 Dec 2026
# when Railway's web service lagged behind its worker.

set -euo pipefail

APP_USER=jaadu
APP_DIR=/opt/jaadu-diet-crm
BRANCH="${BRANCH:-main}"

log() { printf '\n\033[1;32m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Run this with sudo."
[[ -f "$APP_DIR/.env" ]] || die "No $APP_DIR/.env - the app has no configuration."

cd "$APP_DIR"

PREV=$(sudo -u "$APP_USER" git rev-parse --short HEAD)
log "Currently on $PREV"

log "Fetching $BRANCH"
sudo -u "$APP_USER" git fetch --quiet origin "$BRANCH"
sudo -u "$APP_USER" git reset --hard --quiet "origin/$BRANCH"
NOW=$(sudo -u "$APP_USER" git rev-parse --short HEAD)

if [[ "$PREV" == "$NOW" ]]; then
  log "Already on $NOW - restarting anyway to pick up config changes"
else
  log "$PREV -> $NOW"
  sudo -u "$APP_USER" git --no-pager log --oneline "$PREV..$NOW" | sed 's/^/    /'
fi

log "Dependencies"
# env HOME: npm needs a writable cache dir, and sudo -u does not set it.
# This runs after `cd "$APP_DIR"` above, which is what npm ci needs to find the
# lockfile - --prefix alone does not work for that.
sudo -u "$APP_USER" env HOME="$APP_DIR" npm ci --omit=dev --no-audit --no-fund --silent

# Migrations run BEFORE the restart: new code must never meet an old schema.
# migrate.js wraps each migration in its own transaction, so a failure here
# leaves the database consistent and the old code still serving.
log "Migrations (dry run)"
sudo -u "$APP_USER" --preserve-env=NODE_ENV node migrate.js || die "Migration dry run failed - nothing applied, nothing restarted."

log "Migrations (apply)"
sudo -u "$APP_USER" node migrate.js --apply || die "Migration failed - the old code is still running."

log "Restarting"
systemctl restart jaadu-web jaadu-worker

sleep 4
for unit in jaadu-web jaadu-worker; do
  if systemctl is-active --quiet "$unit"; then
    printf '    %-14s running\n' "$unit"
  else
    printf '    %-14s FAILED\n' "$unit"
    journalctl -u "$unit" -n 30 --no-pager
    die "$unit did not come up. Roll back with:  sudo -u $APP_USER git reset --hard $PREV && sudo bash $0"
  fi
done

log "Health check"
for i in $(seq 1 10); do
  if curl -fsS --max-time 5 http://127.0.0.1:3000/health >/dev/null 2>&1; then
    echo "    /health OK"
    log "Deployed $NOW"
    exit 0
  fi
  sleep 2
done

journalctl -u jaadu-web -n 30 --no-pager
die "/health never answered. Roll back:  sudo -u $APP_USER git reset --hard $PREV && sudo bash $0"

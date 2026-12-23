#!/usr/bin/env bash
# Prepare a fresh Debian 12 VM to run the Jaadu Diet CRM.
#
# Run once, as root, on a brand new machine:
#   sudo bash deploy/scripts/provision.sh
#
# It installs Node 22, PostgreSQL, Caddy and the systemd units, and creates the
# database. It does NOT fetch secrets, run migrations or start the app: those are
# deliberate, separate steps so a half-finished provision cannot go live.
#
# Safe to re-run. Every step checks before it acts.

set -euo pipefail

APP_USER=jaadu
APP_DIR=/opt/jaadu-diet-crm
REPO=https://github.com/BCT-Ventures-123/jaadu-diet-crm.git
PG_VERSION=18
DB_NAME=jaadu
DB_USER=jaadu

log() { printf '\n\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*" >&2; }

if [[ $EUID -ne 0 ]]; then
  echo "Run this with sudo." >&2
  exit 1
fi

log "Base packages"
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg git ufw debian-keyring debian-archive-keyring apt-transport-https

# ---------------------------------------------------------------- Node 22
# PostgreSQL version note: this MUST be >= the version of the database we restore
# from. Railway runs 18.6, and pg_dump output only moves forward - a dump from 18
# cannot be restored into 16 or 15. That also rules out the existing shared
# Cloud SQL instance bct-db, which is on 15.
#
# Why Node is pinned: axios is ESM-only. On Node 20.18 a plain require() of it fails
# without --experimental-require-module; from 20.19 require(esm) is on by default.
# Railway only worked because Nixpacks happened to install something new enough.
# That was luck. Node 22 LTS makes it a decision.
if ! command -v node >/dev/null 2>&1 || [[ "$(node -v)" != v22.* ]]; then
  log "Node 22 LTS"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
else
  log "Node $(node -v) already present"
fi

# ---------------------------------------------------------------- PostgreSQL
if ! command -v psql >/dev/null 2>&1; then
  log "PostgreSQL $PG_VERSION"
  install -d /usr/share/postgresql-common/pgdg
  curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
  echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] \
http://apt.postgresql.org/pub/repos/apt $(. /etc/os-release && echo "$VERSION_CODENAME")-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list
  apt-get update -qq
  apt-get install -y -qq "postgresql-$PG_VERSION"
else
  log "PostgreSQL already present: $(psql --version)"
fi

# Debian's postgresql-NN package only creates a cluster when none exists for that
# version, and on a box that already had another major version it may create none
# at all. Make sure ours is there before anything tries to use it.
if ! pg_lsclusters -h 2>/dev/null | awk '{print $1}' | grep -qx "$PG_VERSION"; then
  log "Creating the PostgreSQL $PG_VERSION cluster"
  pg_createcluster "$PG_VERSION" main --start -- --locale=C.UTF-8 --encoding=UTF8
fi

log "Tuning PostgreSQL for a 4 GB box"
CONF_DIR="/etc/postgresql/$PG_VERSION/main/conf.d"
if [[ -d "$(dirname "$CONF_DIR")" ]]; then
  install -d "$CONF_DIR"
  install -m 644 "$APP_DIR/deploy/postgres/tuning.conf" "$CONF_DIR/jaadu.conf" 2>/dev/null \
    || warn "tuning.conf not in place yet; copy it after the first checkout and restart postgresql"
  systemctl restart postgresql || warn "postgresql restart failed; check journalctl -u postgresql"
fi

# ---------------------------------------------------------------- app user
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  log "Service account: $APP_USER"
  adduser --system --group --home "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
fi

# ---------------------------------------------------------------- database
# No password: the app connects over the local socket as the jaadu system user,
# so there is no database credential to leak and no port to attack.
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'" | grep -q 1; then
  log "Database role: $DB_USER"
  sudo -u postgres createuser "$DB_USER"
fi
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1; then
  log "Database: $DB_NAME"
  sudo -u postgres createdb -O "$DB_USER" "$DB_NAME"
fi

# ---------------------------------------------------------------- code
if [[ ! -d "$APP_DIR/.git" ]]; then
  log "Cloning the repo into $APP_DIR"
  git clone --depth 50 "$REPO" "$APP_DIR"
else
  log "Repo already at $APP_DIR"
fi

# Always, not just after a fresh clone. README section 2 has you clone as root
# before running this script, which skipped the branch above and left the whole
# tree root-owned - so `npm ci` as the app user silently installed nothing and
# the units would have started against an empty node_modules.
log "Giving $APP_USER ownership of $APP_DIR"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

# Root will run git in this tree during deploys; without this, git refuses with
# "detected dubious ownership" because the tree belongs to the app user.
git config --global --add safe.directory "$APP_DIR" || true

# npm needs a writable HOME for its cache; the app user's home IS the app dir.
# A real `cd`, not --prefix: npm ci resolves package-lock.json from the working
# directory and ignores --prefix when looking for it. Verified on the VM.
log "Installing production dependencies"
( cd "$APP_DIR" && sudo -u "$APP_USER" env HOME="$APP_DIR" npm ci --omit=dev --no-audit --no-fund )
test -d "$APP_DIR/node_modules" || { echo "npm ci produced no node_modules" >&2; exit 1; }

# ---------------------------------------------------------------- Caddy
if ! command -v caddy >/dev/null 2>&1; then
  log "Caddy"
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
    | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
    | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get update -qq
  apt-get install -y -qq caddy
fi

# ---------------------------------------------------------------- firewall
log "Firewall: 80, 443, and SSH from IAP only"
ufw allow 80/tcp  >/dev/null
ufw allow 443/tcp >/dev/null
# SSH must stay reachable or this script locks you out of your own machine.
# IAP tunnels still arrive on port 22 - they come from Google's range, not from
# the client - so "no SSH rule at all" is NOT the same as "SSH over IAP". Allow
# the IAP range and nothing else; the wider internet still cannot reach port 22.
ufw allow from 35.235.240.0/20 to any port 22 proto tcp >/dev/null
# If you cannot use IAP, open 22 to your own address instead, never to 0.0.0.0/0:
#   ufw allow from <your.ip.here> to any port 22 proto tcp
ufw --force enable >/dev/null
ufw status verbose

# ---------------------------------------------------------------- systemd
log "Installing systemd units"
install -m 644 "$APP_DIR"/deploy/systemd/jaadu-*.service /etc/systemd/system/
install -m 644 "$APP_DIR"/deploy/systemd/jaadu-*.timer   /etc/systemd/system/
install -d -m 755 /etc/jaadu
systemctl daemon-reload

cat <<'NEXT'

  Provisioned. Nothing is running yet, and that is on purpose.

  What is left, in order:

   1. Put the 88 environment variables in /opt/jaadu-diet-crm/.env
        sudo -u jaadu install -m 600 /dev/null /opt/jaadu-diet-crm/.env
        sudo -u jaadu nano /opt/jaadu-diet-crm/.env
      DATABASE_URL becomes the local socket:
        DATABASE_URL=postgres:///jaadu?host=/var/run/postgresql

   2. Restore the data (see docs/gcp-migration-plan.md section 6)

   3. Settings for the backup job
        sudo nano /etc/jaadu/backup.env      # BACKUP_BUCKET=gs://...

   4. Set the hostname in /etc/caddy/Caddyfile, then
        sudo systemctl reload caddy

   5. Start it
        sudo bash /opt/jaadu-diet-crm/deploy/scripts/deploy.sh

NEXT

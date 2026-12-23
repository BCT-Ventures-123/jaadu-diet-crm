#!/usr/bin/env bash
# Nightly dump of the CRM database to Cloud Storage.
#
# Run by jaadu-backup.timer at 02:30 IST. To run by hand:
#   sudo systemctl start jaadu-backup && journalctl -u jaadu-backup -n 40
#
# Cloud SQL would have done this invisibly. We chose Postgres on the VM, so this
# script IS the backup. If it stops working, nothing else is protecting the data:
# the whole order book, every confirmation and every call outcome.
#
# Settings live in /etc/jaadu/backup.env:
#   BACKUP_BUCKET=gs://jaadu-crm-backups

set -euo pipefail

DB_NAME="${DB_NAME:-jaadu}"
BACKUP_BUCKET="${BACKUP_BUCKET:?BACKUP_BUCKET is not set - see /etc/jaadu/backup.env}"
KEEP_LOCAL_DAYS="${KEEP_LOCAL_DAYS:-2}"
LOCAL_DIR="${LOCAL_DIR:-/var/tmp/jaadu-backups}"

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
FILE="jaadu-${STAMP}.dump"
LOCAL="$LOCAL_DIR/$FILE"

mkdir -p "$LOCAL_DIR"

echo "[backup] dumping $DB_NAME"
# -Fc is the custom format: compressed, and pg_restore can read it selectively.
pg_dump -Fc --no-owner --no-acl -d "$DB_NAME" -f "$LOCAL"

SIZE=$(stat -c %s "$LOCAL")
echo "[backup] $FILE is $(numfmt --to=iec "$SIZE")"

# A dump far smaller than expected means something truncated. 394 MB of data
# compresses to roughly 50-80 MB, so anything under 10 MB is a red flag worth
# failing on rather than quietly uploading.
if (( SIZE < 10485760 )); then
  echo "[backup] REFUSING to upload: dump is under 10 MB, which is far too small." >&2
  echo "[backup] Check the database before trusting any backup in this bucket." >&2
  exit 1
fi

echo "[backup] uploading to $BACKUP_BUCKET"
gcloud storage cp "$LOCAL" "$BACKUP_BUCKET/$FILE" --quiet

echo "[backup] verifying the uploaded object exists"
gcloud storage ls "$BACKUP_BUCKET/$FILE" >/dev/null

# Keep a couple of days locally: restoring from disk beats pulling from GCS at 3 AM.
find "$LOCAL_DIR" -name 'jaadu-*.dump' -mtime "+$KEEP_LOCAL_DAYS" -delete

echo "[backup] done: $BACKUP_BUCKET/$FILE"
echo "[backup] retention in the bucket is a lifecycle rule, not this script."

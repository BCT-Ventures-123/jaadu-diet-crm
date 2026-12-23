# Deploying the CRM on Google Cloud

Everything here targets **one Compute Engine VM** in `asia-south1`, running the web
process, the worker and PostgreSQL side by side, with Caddy in front for TLS.

The reasoning, the costs and the cutover sequence live in
[`docs/gcp-migration-plan.md`](../docs/gcp-migration-plan.md). This file is the commands.

```
deploy/
  Caddyfile              TLS + reverse proxy to :3000
  postgres/tuning.conf   Postgres settings for a 4 GB box
  systemd/               web, worker, nightly backup + timer
  scripts/
    provision.sh         once, on a fresh VM
    deploy.sh            every release: fetch, install, migrate, restart
    backup.sh            nightly pg_dump to Cloud Storage
    restore-test.sh      prove the backups actually restore
```

---

## 1. Create the infrastructure

Set these once per shell:

```bash
export PROJECT=jaadu-crm              # your GCP project id
export REGION=asia-south1
export ZONE=asia-south1-a
export VM=jaadu-crm
export BUCKET=gs://jaadu-crm-backups  # must be globally unique
```

```bash
gcloud config set project "$PROJECT"
gcloud services enable compute.googleapis.com storage.googleapis.com iap.googleapis.com
```

**A static IP first.** The DNS record points at this, and an ephemeral address would
change on restart and silently break every webhook.

```bash
gcloud compute addresses create "${VM}-ip" --region "$REGION"
gcloud compute addresses describe "${VM}-ip" --region "$REGION" --format='value(address)'
```

Note that address — it is the A record.

**The VM.** `e2-medium` is a floor, not a preference: 4 GB has to hold Postgres plus two
Node processes. The 50 GB disk is not about capacity (the database is 394 MB) — on
`pd-balanced`, IOPS scale with size, and a 10 GB disk is throttled hard enough to hurt.

```bash
gcloud compute instances create "$VM" \
  --zone "$ZONE" \
  --machine-type e2-medium \
  --image-family debian-12 --image-project debian-cloud \
  --boot-disk-size 50GB --boot-disk-type pd-balanced \
  --address "$(gcloud compute addresses describe "${VM}-ip" --region "$REGION" --format='value(address)')" \
  --scopes https://www.googleapis.com/auth/devstorage.read_write \
  --tags https-server,http-server
```

**Firewall.** Only 80 and 443 from the internet. SSH goes through IAP, so port 22 stays
shut to the world.

```bash
gcloud compute firewall-rules create allow-web \
  --allow tcp:80,tcp:443 --target-tags http-server,https-server \
  --description "Caddy: ACME challenge and HTTPS"

gcloud compute firewall-rules create allow-iap-ssh \
  --allow tcp:22 --source-ranges 35.235.240.0/20 \
  --description "SSH via IAP only, never from the open internet"
```

**The backup bucket.** Versioning matters: without it, anything that can write to the
bucket can also erase its own tracks.

```bash
gcloud storage buckets create "$BUCKET" --location "$REGION" --uniform-bucket-level-access
gcloud storage buckets update "$BUCKET" --versioning

cat > /tmp/lifecycle.json <<'JSON'
{"rule":[
  {"action":{"type":"Delete"},"condition":{"age":30,"isLive":true}},
  {"action":{"type":"Delete"},"condition":{"age":7,"isLive":false}}
]}
JSON
gcloud storage buckets update "$BUCKET" --lifecycle-file=/tmp/lifecycle.json
```

Thirty days of live dumps; deleted versions linger a week in case a bad script removes
one. At roughly 60 MB a dump that is a couple of gigabytes — cents a month.

---

## 2. Provision the machine

```bash
gcloud compute ssh "$VM" --zone "$ZONE" --tunnel-through-iap
```

On the VM:

```bash
sudo apt-get update -qq && sudo apt-get install -y -qq git
sudo git clone --depth 50 https://github.com/BCT-Ventures-123/jaadu-diet-crm.git /opt/jaadu-diet-crm
sudo bash /opt/jaadu-diet-crm/deploy/scripts/provision.sh
```

`provision.sh` installs Node 22, PostgreSQL 16, Caddy and the systemd units, creates the
`jaadu` user and database, and closes the firewall. It deliberately **does not** start
the app or fetch any secret — a half-finished provision must not go live.

It is safe to re-run.

---

## 3. Configuration

```bash
sudo -u jaadu install -m 600 /dev/null /opt/jaadu-diet-crm/.env
sudo -u jaadu nano /opt/jaadu-diet-crm/.env
```

Copy the 88 variables across from Railway, with one change — the database is now local:

```
DATABASE_URL=postgres:///jaadu?host=/var/run/postgresql
```

No password, no port. The app connects over the Unix socket as the `jaadu` system user,
so there is no database credential to leak and nothing listening on the network.

Then the backup settings:

```bash
sudo install -d -m 755 /etc/jaadu
sudo tee /etc/jaadu/backup.env >/dev/null <<EOF
BACKUP_BUCKET=$BUCKET
DB_NAME=jaadu
EOF
sudo chmod 644 /etc/jaadu/backup.env
```

---

## 4. The domain

Point an A record for your hostname at the static IP from step 1, TTL 300 while
migrating.

```bash
sudo sed -i 's/crm\.example\.com/crm.yourdomain.com/' /etc/caddy/Caddyfile
sudo cp /opt/jaadu-diet-crm/deploy/Caddyfile /etc/caddy/Caddyfile   # if not already
sudo systemctl reload caddy
```

Caddy obtains the certificate on first request. Confirm before going further:

```bash
curl -I https://crm.yourdomain.com/health
```

A 200 means TLS works. Nothing is live yet — no vendor is sending here.

---

## 5. Bring the data over

**Do this after 22:00 IST.** The freeze is about 15 minutes at 394 MB.

Stop Railway's **worker** first, so no cron job writes mid-dump.

```bash
# on the VM, with Railway's connection string
pg_dump -Fc --no-owner --no-acl -d "$RAILWAY_DATABASE_URL" -f /var/tmp/railway.dump
sudo -u jaadu pg_restore --no-owner --no-acl -d jaadu /var/tmp/railway.dump
```

Check it arrived:

```bash
sudo -u jaadu psql -d jaadu -c "
  SELECT 'orders_master' AS t, COUNT(*) FROM orders_master
  UNION ALL SELECT 'order_status_events', COUNT(*) FROM order_status_events
  UNION ALL SELECT 'lead_call_log', COUNT(*) FROM lead_call_log;"
```

Compare against the same query on Railway. They must match.

---

## 6. Start it

```bash
sudo bash /opt/jaadu-diet-crm/deploy/scripts/deploy.sh
sudo systemctl enable --now jaadu-web jaadu-worker jaadu-backup.timer
```

`deploy.sh` runs the migration dry run first and refuses to restart if it fails, so a bad
migration leaves the old code serving rather than taking the site down.

Watch it:

```bash
journalctl -u jaadu-web -f
journalctl -u jaadu-worker -f      # [AmanRole], [Shiprocket], autopilot
```

---

## 7. Prove the backups work

Before re-pointing a single webhook:

```bash
sudo systemctl start jaadu-backup
journalctl -u jaadu-backup -n 30 --no-pager

sudo -u jaadu bash -c 'set -a; . /etc/jaadu/backup.env; set +a; \
  bash /opt/jaadu-diet-crm/deploy/scripts/restore-test.sh'
```

This restores the newest dump into a scratch database and prints row counts. A backup
nobody has restored is not a backup.

---

## 8. Re-point the webhooks

**One at a time**, confirming each arrives before moving to the next. Railway stays up
and receiving throughout.

| Where | Set to |
|---|---|
| Shopify admin → Notifications | `https://crm.yourdomain.com/webhook/shopify/order-created` |
| Razorpay dashboard → Webhooks | `https://crm.yourdomain.com/webhook/razorpay` |
| Shiprocket → webhook settings | `https://crm.yourdomain.com/webhook/courier/status` |
| WhatsApp bridge config | `https://crm.yourdomain.com/api/wa/result` and `/api/wa/health` |

Watch each one land:

```bash
journalctl -u jaadu-web -f | grep -i webhook
```

**The rollback window closes here.** Once orders are written on the VM they do not exist
in Railway's database. Up to this point, rolling back is just pointing the webhooks back.

Stop Railway afterwards, but **do not delete it for at least a week**.

---

## Day to day

```bash
# release
sudo bash /opt/jaadu-diet-crm/deploy/scripts/deploy.sh

# logs
journalctl -u jaadu-web -n 100 --no-pager
journalctl -u jaadu-worker -f

# restart one process
sudo systemctl restart jaadu-worker

# backups
systemctl list-timers jaadu-backup.timer
gcloud storage ls "$BUCKET" | tail -5
```

### Worth setting up once

An uptime check on `https://crm.yourdomain.com/health` with an alert **to a phone, not an
inbox**. On Railway the platform noticed when things died. Here nothing does unless you
build it.

Add one for the backup too: a dump that silently stops running is the failure that only
shows up on the day you need it.

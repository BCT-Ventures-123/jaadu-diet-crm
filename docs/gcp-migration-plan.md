# Moving the CRM from Railway to Google Cloud

Status: **plan only — nothing has been built or changed.** Written 2026-12-23.

Decisions already taken by the owner:

- **One Compute Engine VM**, not Cloud Run, not Kubernetes.
- **A custom domain**, so webhooks never have to be re-pointed again.
- **Plan and cost first**, build second.
- **Option B: PostgreSQL on the same VM**, not managed Cloud SQL.
- Railway costs **$40–50/month** today, which is the baseline to beat.
- **One person holds every vendor dashboard** — Shopify, Razorpay, Shiprocket and the
  WhatsApp bridge. No cross-team coordination is needed, so the cutover can run in a
  single sitting.

Because Option B was chosen, **this project now owns its own backups**. Section 4a is
not optional and must be finished and tested *before* the cutover, not after it.

---

## 1. What is actually running today

| Piece | Today on Railway |
|---|---|
| Web | `node server.js` — Express, serves 6 HTML pages + the API |
| Worker | `node cron_jobs.js` — 16 `node-cron` schedules |
| Database | Railway Postgres |
| Config | 88 environment variables, many of them live credentials |
| Build | Nixpacks (no Dockerfile in the repo) |

Two facts make this migration straightforward:

- **The app writes nothing to local disk.** Every write goes to Postgres or an external API. There is no upload directory, no file cache, nothing to copy across.
- **It is small.** Nine npm dependencies and 692 KB of static assets.

One fact makes it fiddly: **four endpoints are called by outside services**, each configured in a different vendor's dashboard. Those are the migration's real risk, not the servers.

### The Node version trap

`axios` is ESM-only. On Node 20.18 a plain `require()` of it fails without
`--experimental-require-module`; from Node 20.19 onward `require(esm)` is enabled by
default. The flag appears nowhere in `package.json`, `Procfile` or `railway.json`, so
production only works because Nixpacks happens to install a new enough Node.

**That is luck, not configuration.** Pin the version explicitly on the VM —
Node 22 LTS — and add an `engines` field to `package.json` so it can never drift.

---

## 2. Target shape

A single VM in **asia-south1 (Mumbai)** — closest region to the customers, the couriers
and the call centre.

```
                    crm.jaadudiet.com
                           │  (A record → static IP)
                    ┌──────▼─────────────────────────────┐
                    │  Compute Engine VM (asia-south1)   │
                    │  e2-medium · 2 vCPU · 4 GB         │
                    │                                    │
                    │  Caddy :443  ──► :3000 server.js   │
                    │                  cron_jobs.js      │
                    │  PostgreSQL :5432 (localhost only) │
                    │  (all under systemd)               │
                    └──────┬─────────────────────────────┘
                           │  nightly pg_dump
                    ┌──────▼──────────────┐
                    │  Cloud Storage      │
                    │  (versioned, 30d)   │
                    └─────────────────────┘
```

Postgres listens on `localhost` only — it is never exposed to the network, so
`DATABASE_URL` becomes a local socket and there is no database port to attack.

Both processes sit on one box, exactly as Railway runs them today. **systemd** restarts
either if it dies, which is what Railway's `restartPolicyType: ON_FAILURE` does now.

**Caddy** terminates TLS and renews Let's Encrypt certificates on its own. A Google
HTTPS Load Balancer would also work and give a Google-managed certificate, but it costs
roughly as much again as the VM and buys nothing at one instance.

### One deployment, not two

Worth calling out: on 18 Dec the Railway **web** service was serving older code than the
**worker**, so the database was correct while Aman's page was wrong. It took about an
hour to find.

On one VM both processes restart from the same checkout. That failure cannot recur.

---

## 3. Cost

All figures **USD, on-demand, asia-south1**, from third-party pricing aggregators
(gcloud-compute.com, last updated 2026-12-20; bytebase.com/dbcost, undated).
**Confirm in the official GCP Pricing Calculator before committing** — these are not
Google's own pages, and the compute figures carry no currency label.

### Compute

| Machine | vCPU / RAM | On-demand | 1-year commit | 3-year commit |
|---|---|---|---|---|
| e2-small | 2 shared / 2 GB | $14.69 | $9.25 | $6.61 |
| **e2-medium** | 2 shared / 4 GB | **$29.38** | **$18.51** | $13.22 |

### Database

| Instance | vCPU / RAM | Monthly (compute only) |
|---|---|---|
| db-f1-micro | 1 / 0.6 GB | $9 |
| **db-g1-small** | 1 / 1.7 GB | **$31** |

Cloud SQL figures are **compute only** — storage, IOPS, backups and egress are billed
on top.

### Chosen: Option B — VM only, Postgres on the same box

| | Monthly |
|---|---|
| e2-medium (2 vCPU, 4 GB) | $29.38 |
| Boot + data disk, snapshots | ~$6–10 |
| Static IP, egress | ~$2–4 |
| **Total** | **~$38–43** |

With a 1-year commitment on the VM this drops to roughly **$27–32**.

For reference, the option not taken — VM plus managed Cloud SQL `db-g1-small` — came to
about **$70/month** ($29.38 + $31 + extras), or ~$58 with a commitment.

### What this does and does not buy

Railway costs **$40–50/month** today. Option B lands at **~$38–43**, so the saving is
somewhere between nothing and about $10 a month.

**The financial case for this move is thin, and that is fine** — the reasons to do it
are a fixed outbound IP, a domain you own, one deployment instead of two drifting
services, and consolidation onto infrastructure you control. Those are real. Just do not
expect the bill to be the win.

What you give up by not using Cloud SQL: automated backups, point-in-time recovery, and
managed patching. **You now own all three.** See section 4a.

`e2-medium` is the floor for Option B, not a preference — 4 GB has to hold Postgres plus
two Node processes. `e2-small` at 2 GB would thrash under the fast-flow queries.

---

## 3a. How big the database actually is

Measured on Railway, 2026-12-23: **394 MB total.**

| Table | Size | What it is |
|---|---|---|
| `order_status_events` | 139 MB | Append-only audit log — every move, confirm, cancel |
| `shipment_tracking` | 92 MB | Courier status history |
| `wa_events` | 50 MB | WhatsApp delivery and tap events |
| `orders_master` | 35 MB | The orders themselves |
| `wa_messages` | 27 MB | Messages sent |
| `autopilot_runs` | 19 MB | One row per autopilot cycle |
| `lead_call_log` | 6.8 MB | Call outcomes |
| `ivr_calls` | 5.6 MB | IVR attempts |

Three things follow from this.

**The cutover freeze is short.** A `pg_dump -Fc` of 394 MB compresses to roughly
50–80 MB and restores in minutes, not hours. Budget **15 minutes** for the dump and
restore, not an evening. That materially lowers the risk of the whole move.

**Backups are nearly free.** 30 compressed daily dumps is a few gigabytes in Cloud
Storage — cents per month. There is no cost argument for skipping section 3b.

**The whole database fits in RAM.** On a 4 GB box, set `shared_buffers` to about 1 GB
and `effective_cache_size` to about 2 GB and Postgres will serve almost everything from
memory. Expect this to be *faster* than Railway, not slower.

### Disk: take 50 GB, not 10 GB

394 MB would fit on the smallest disk available, but **do not size the disk to the
data.** On Google's `pd-balanced` disks, IOPS and throughput scale with disk size — a
10 GB disk is throttled hard enough to hurt a database. 50 GB costs a few dollars a
month and buys both headroom and speed.

### What is actually growing

The four biggest tables are all **append-only logs**, not business records:
`order_status_events`, `shipment_tracking`, `wa_events` and `autopilot_runs` together
are **300 MB of the 394 MB** — three quarters of the database is history.

`autopilot_runs` gets a row every cycle and the autopilot ticks every minute. That one
grows on a clock, regardless of how the business does.

None of this is urgent at 394 MB. But worth deciding a retention policy within the first
few months — something like: keep `autopilot_runs` and `wa_events` for 90 days, keep
`order_status_events` forever because it is the audit trail that explains why an order
went where it went. Do this *after* the migration, not during it.

---

## 3b. Backups — mandatory, because Option B was chosen

Cloud SQL would have done this invisibly. On a self-hosted Postgres, **nothing backs up
unless you build it.** A VM can be deleted by one wrong click, a disk can fail, and a
bad migration can wipe a table at 2 AM. This database holds every order, confirmation
and call outcome the business has.

Three layers, all built and *tested* before the cutover:

**1. Nightly logical dump to Cloud Storage**

- `pg_dump -Fc` on a cron (say 02:30 IST, after the day's work and before Shopify's
  morning traffic) to a Cloud Storage bucket.
- Bucket lifecycle rule: keep 30 daily, then expire. Enable **object versioning** so a
  compromised VM cannot erase history.
- The VM's service account gets write-only access to that bucket — not delete.

**2. Daily disk snapshots**

- A Compute Engine snapshot schedule on the data disk, 7-day retention. Covers the
  whole machine, not just the database — Caddy config, systemd units, `.env`.

**3. Point-in-time recovery (optional but cheap)**

- Turn on WAL archiving to the same bucket. Without it, the worst case is losing a full
  day's orders; with it, minutes.
- If this feels like too much on day one, accept the 24-hour exposure *knowingly* and
  write it down — do not leave it undecided.

**The test that matters:** restore last night's dump into a scratch database and run
`migrate.js` plus the app against it. A backup nobody has restored is not a backup. Do
this once before cutover and once a quarter after.

> Honest note: layers 1 and 2 are perhaps two hours of work, and they are the entire
> difference between Option B being a sensible saving and being a liability. If they do
> not get built, Option A was the right answer after all.

---

## 4. The custom domain

Pick a hostname on a domain you already control — `crm.jaadudiet.com` or similar.
Everything below assumes that.

1. **Reserve a static external IP** in asia-south1 and attach it to the VM. Do this
   first; the DNS record points at it, and an ephemeral IP would change on restart.
2. **Create an A record** for `crm` pointing at that IP. Set TTL to 300 while migrating,
   raise it afterwards.
3. **Install Caddy** on the VM with a two-line config. It obtains and renews the
   certificate automatically — no certbot cron, no expiry surprises.
4. **Firewall:** allow 80 and 443 from anywhere (443 for traffic, 80 for the ACME
   challenge). Allow nothing else inbound. SSH via IAP rather than an open port 22.
5. **Verify** the certificate and `/health` over HTTPS before touching any webhook.

### The outbound-IP bonus

A VM with a static IP has a **fixed outbound address**. Several vendors — Shiprocket and
the 9ance telephony API among them — allow IP allowlisting. Railway gives you no stable
egress IP, so that was never an option. Worth asking each vendor about once this lands;
it is a genuine security gain that the move makes possible.

---

## 5. Webhook re-pointing

This is where migrations lose orders. Four inbound endpoints, each in a different
dashboard, each needing the new hostname.

| Endpoint | Caller | Configured in | What breaks if missed |
|---|---|---|---|
| `/webhook/shopify/order-created` | Shopify | Shopify admin → Notifications / custom app | **New orders never reach the CRM.** Nothing gets called. |
| `/webhook/razorpay` | Razorpay | Razorpay dashboard → Webhooks | Prepaid payments are not recorded against orders |
| `/webhook/courier/status` | Shiprocket / courier | Shiprocket webhook settings | Delivery status, OFD and NDR all go stale |
| `/api/wa/result`, `/api/wa/health` | WhatsApp bridge | The bridge service's own config | WhatsApp sends stop being recorded; taps are lost |

Also check, though these are **outbound** and need no change:
`IVR_FORWARD_URL`, `CALLYZER_BASE_URL`, the Google Sheets export, and the 9ance API.

**Method:** re-point them **one at a time**, confirm each is arriving on the new host
before moving to the next. Do not change all four and then look.

A quiet-period note: Shopify order webhooks arrive around the clock, so there is no
window where missing one is free. Keep Railway running and receiving until each vendor
is confirmed switched.

---

## 5a. Every place a change is needed

Found by testing on the shadow box, not by reading. Five integrations point at
Railway, and only one of them is a Shopify webhook.

| # | Where | What to change | Status |
|---|---|---|---|
| 1 | **Shopify** admin -> Settings -> Notifications -> Webhooks | Order creation -> `https://crm.jaadudiet.com/webhook/shopify/order-created` | **Done.** A second subscription is live and ingesting. At cutover, delete the Railway one. |
| 2 | **Razorpay** dashboard -> Webhooks | -> `https://crm.jaadudiet.com/webhook/razorpay` | Still on Railway |
| 3 | **Shiprocket** -> webhook settings | -> `https://crm.jaadudiet.com/webhook/courier/status` | Still on Railway |
| 4 | **WhatsApp bridge** service config | Poll `https://crm.jaadudiet.com` instead of Railway: it calls `/api/wa/queue`, `/api/wa/check`, `/api/wa/result`, `/api/wa/health` with the `x-wa-key` header | Still on Railway |
| 5 | **Telephony / IVR provider** dashboard, flow `15918` | Key-press callback -> `https://crm.jaadudiet.com/ivr/keypress?key=<IVR_WEBHOOK_KEY>` | Still on Railway |

### The WhatsApp bridge cannot be tested in parallel. At all.

Tried on 2026-12-23 at 17:40 IST and it cost a real customer their confirmation.
Recording it so nobody tries again.

`WA_MODE=test` gates what the CRM will **offer**, so no wrong message is ever
sent. That is only half of it. The bridge also **posts results back** - taps,
delivery receipts, reads - for messages Railway sent earlier, and those go to
whatever `CRM_BASE_URL` points at. The new CRM has never seen those `send_id`s,
so it answers 404 and the result is dropped:

```
[bridge] INFO click {"send_id":"bec18d7c-...-s1","event":"clicked_confirm"}
[bridge] WARN result dropped by CRM {"status":404,"event":"clicked_confirm"}
```

A customer pressed Confirm and, as far as Railway knows, nothing happened.

There is no window where this is safe - not at 7 PM, not at midnight. Customers
tap at all hours, and the bridge has a single URL. The only safe moment to point
it here is **after** the cutover restore, when this database holds every
`send_id` the bridge might report on.

So: restore first, switch the bridge second. Never the other way round, and
never "just for a few minutes to check".

### What is NOT a change, despite appearances

**`ivr.jaadudiet.com` stays exactly as it is.** It resolves to 8.231.112.54,
which is `bct-app-server`, the *legacy* IVR receiver - not Railway and not the
CRM. `IVR_FORWARD_URL` is outbound only: when the CRM receives a key press for a
call it did not place, it forwards it there so the old campaign keeps working.
Re-pointing it would break that, not help.

**DNS needs nothing further.** `crm.jaadudiet.com` is already an A record to
8.234.75.81 with a working certificate.

**9ance needs no URL change** - the CRM polls it, not the other way round.

### Environment changes on the VM at cutover

Deleting `/etc/jaadu/override.env` restores all four in one step, which is why
`cutover.sh` does it rather than leaving it to memory:

| Variable | Shadow value | After cutover |
|---|---|---|
| `WA_MODE` | `test` | `on` (from .env) |
| `IVR_MODE` | `off` | `on` (from .env) |
| `GOOGLE_SHEET_ID` | blank | the real sheet |
| `SHOPIFY_ACCESS_TOKEN` | blank | the real token |

Optional, decided separately: **delete `NINEANCE_JWT`** from `.env` so the
email/password login takes effect and Call logs stops showing only Surbhi.

---

## 6. Cutover

The call-centre flow runs 08:57–18:30 IST, so the database freeze must sit outside it.
**Target: after 22:00 IST**, which leaves the whole night to recover if something fails.

**Beforehand** (no downtime, do days ahead)

1. Build the VM, install Node 22, PostgreSQL, Caddy and the systemd units.
2. Put the 88 environment variables in a root-only `.env` on the VM (mode `600`), or
   Secret Manager. `DATABASE_URL` now points at local Postgres.
3. Restore a **practice copy** of the production database and run the app against it.
   Confirm the pages load, the fast-flow lists populate, and `migrate.js` reports every
   migration applied.
4. **Build and test the backups** (section 3b) against that practice copy — dump,
   restore into a scratch database, run the app on it. Do this before, not after.
5. Point the domain at the new VM and verify TLS and `/health`. Nothing is live yet —
   no vendor is sending to it.

**Cutover night** (one sitting, since you hold every dashboard)

6. Stop the Railway **worker** first so no cron job writes mid-dump.
7. `pg_dump -Fc` from Railway → `pg_restore` into the VM's Postgres. Note the finish time.
8. Start both systemd units. Check row counts against Railway for `orders_master`,
   `lead_call_log`, `order_status_events`, `wa_messages`.
9. Re-point the four webhooks, one at a time, confirming each arrives before moving on.
10. Stop Railway — but **do not delete it** for at least a week. It is the rollback.
11. Run one backup by hand and confirm the file lands in the bucket.
12. Watch overnight: new Shopify orders arriving, WhatsApp sending, cron jobs ticking
    (`[AmanRole]`, `[Shiprocket]`, autopilot).

**Morning after**

13. Be present for the 08:57 opening. That is when the 3/5/10 flow, the hand-over job
    and the call-centre queues all exercise at once — and it is the first real test.

### Rollback

Up to step 9, rollback is simple: point the webhooks back at Railway and restart its
worker. Railway still holds the data and nothing has diverged.

**After step 9 the rollback window closes.** Orders written to the VM's Postgres do not
exist in Railway's database, so going back would lose them. From that point it is
fix-forward only — which is exactly why steps 1–5 are rehearsed in full beforehand.

---

## 7. Still open

Answered: Railway costs $40–50/month; one person holds every vendor dashboard;
Option B (Postgres on the VM) is chosen; the database is 394 MB, so the disk is
50 GB `pd-balanced` and the cutover freeze is about 15 minutes.

**Nothing is blocking the build.** Domain, TLS, VM and database are all in place.

Settled since this was written:

- The domain is **crm.jaadudiet.com**, A record to the static IP **8.234.75.81**,
  with a Let's Encrypt certificate that renews itself.
- Railway runs **PostgreSQL 18.6**, so the VM runs **18.7**. A dump only restores
  forward, which also rules out the shared Cloud SQL instance **bct-db** (15) -
  it was otherwise tempting, since it already has managed backups and PITR.
- The app is running on the VM and  answers 200 over HTTPS.
- Both units carry a **pre-cutover safe mode** drop-in forcing  and
  , so nothing here can message or call a customer before cutover.
  Deleting those two files is a required step on the night.

What is left is the data: a practice restore, then the real one.

Everything else can be built without it. The domain is only needed at step 5 of the
cutover, when the certificate is issued.

---

## 8. Work to do once the plan is agreed

Infrastructure, in order:

- Create the VM (e2-medium, asia-south1), reserve and attach a static IP
- Node 22 + PostgreSQL on the box; `engines` field in `package.json` to pin the version
- systemd units for `server.js` and `cron_jobs.js`, both restart-on-failure
- Caddyfile for `crm.jaadudiet.com` → `localhost:3000`
- Firewall: 80 and 443 open, SSH via IAP only
- **Backups: nightly `pg_dump` to Cloud Storage, disk snapshot schedule** — section 3b
- A deploy script (pull, `npm ci`, `migrate.js --apply`, restart both units)
- Root-only `.env` for the 88 variables, or Secret Manager
- Uptime check on `/health` with an alert to a phone, not an inbox

Repo changes, which I can do now and are harmless on Railway:

- `engines: { "node": ">=22" }` in `package.json`
- A `.gitignore` entry for the stray `fast-flow-timeline_*.csv` exports
- Optionally a `.gitattributes` to end the mixed LF/CRLF churn that has cost time on
  every commit this month

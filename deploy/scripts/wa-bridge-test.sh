#!/usr/bin/env bash
# Point the WhatsApp bridge at the new CRM just long enough to prove it works,
# then put it straight back. Run from a machine with gcloud, not from the VM.
#
#   bash deploy/scripts/wa-bridge-test.sh
#
# The bridge (Cloud Run service `whatsapp-auto`) has a SINGLE CRM_BASE_URL, so
# while it points here, Railway's WhatsApp queue is not being collected and real
# customers get their messages late. Nothing is lost - the bridge re-reads the
# queue - but run this when volume is low, after 19:00 IST.
#
# The rollback is on a trap: if this script fails, times out, or is interrupted,
# the bridge still goes back to Railway. That is the whole point of scripting it
# rather than typing two commands and hoping.
#
# Safe because the CRM on the VM is in WA_MODE=test: it will only ever hand the
# bridge the number in WA_TEST_NUMBERS. The bridge has no allowlist of its own -
# the gate is entirely on the CRM side.

set -uo pipefail

PROJECT=bct-ventures
REGION=asia-south1
SERVICE=whatsapp-auto
NEW_URL=https://crm.jaadudiet.com
VM=jaadu-crm
ZONE=asia-south1-a
WINDOW_SECONDS=${WINDOW_SECONDS:-360}      # hard cap on how long Railway waits

log()  { printf '\n\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

on_vm() {
  gcloud compute ssh "$VM" --project "$PROJECT" --zone "$ZONE" \
    --tunnel-through-iap --quiet --command "$1" 2>/dev/null
}

log "Reading the bridge's current setting"
# gcloud renders this as a python-style list, e.g. ['https://...'], so strip the
# brackets and quotes - feeding that straight back as a URL would set garbage.
OLD_URL=$(gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" \
  --format="value(spec.template.spec.containers[0].env.filter(\"name:CRM_BASE_URL\").extract(\"value\"))" 2>/dev/null \
  | tr -d "[]'\"" | tr -d '[:space:]')
[[ -n "$OLD_URL" ]] || die "Could not read CRM_BASE_URL from $SERVICE. Nothing changed."
echo "    now: $OLD_URL"
[[ "$OLD_URL" == "$NEW_URL" ]] && die "Already pointing at $NEW_URL. Nothing to do."

restore() {
  log "Putting the bridge back on Railway"
  if gcloud run services update "$SERVICE" --project "$PROJECT" --region "$REGION" \
       --update-env-vars "CRM_BASE_URL=$OLD_URL" --quiet >/dev/null 2>&1; then
    echo "    restored: $OLD_URL"
  else
    warn "RESTORE FAILED. Run this by hand, now:"
    warn "  gcloud run services update $SERVICE --project $PROJECT --region $REGION --update-env-vars CRM_BASE_URL=$OLD_URL"
  fi
}
trap restore EXIT INT TERM

log "What the CRM is holding for the test number"
on_vm 'sudo bash /tmp/wa_queue.sh 2>/dev/null | tail -4' | sed 's/^/    /'

log "Switching the bridge to $NEW_URL"
gcloud run services update "$SERVICE" --project "$PROJECT" --region "$REGION" \
  --update-env-vars "CRM_BASE_URL=$NEW_URL" --quiet >/dev/null \
  || die "Switch failed. The trap will restore anyway."
echo "    done - Railway's WhatsApp is paused from this moment"

log "Waiting for a message to actually be sent (cap ${WINDOW_SECONDS}s)"
START=$(date +%s)
SENT=0
while (( $(date +%s) - START < WINDOW_SECONDS )); do
  OUT=$(on_vm "sudo -u jaadu psql -d jaadu -tAc \"SELECT send_id || ' | ' || status || ' | ' || COALESCE(sent_at::text,'-') FROM wa_messages WHERE status = 'sent' AND sent_at > now() - interval '20 minutes' ORDER BY sent_at DESC LIMIT 3\"")
  if [[ -n "${OUT// }" ]]; then
    log "SENT"
    echo "$OUT" | sed 's/^/    /'
    SENT=1
    break
  fi
  printf '    %ds elapsed, still waiting (bridge polls every 60s)\n' "$(( $(date +%s) - START ))"
  sleep 20
done

if (( SENT == 0 )); then
  warn "Nothing was marked sent inside the window."
  warn "Check the bridge's own logs:"
  warn "  gcloud run services logs read $SERVICE --project $PROJECT --region $REGION --limit 40"
fi

log "Results the bridge posted back"
on_vm "sudo -u jaadu psql -d jaadu -c \"SELECT send_id, status, sent_at, delivered_at, read_at, error_code FROM wa_messages WHERE sent_at > now() - interval '20 minutes' ORDER BY sent_at DESC LIMIT 5\"" | sed 's/^/    /'

# the trap restores the bridge

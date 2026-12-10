#!/usr/bin/env bash
# Manual walkthrough of requestPlaces and bookPlace against a locally running event-api, the mocks
# and Postgres (see "Smoke walkthrough" in the service README).
#
# Env (defaults match .env.example with the ports published on the host):
#   API=http://localhost:3002   MOCKS=http://localhost:4000
#   DATABASE_URL=postgresql://postgres:postgres@localhost:5440/event   (used to seed the DRAFT)
set -u
API="${API:-http://localhost:3002}"
MOCKS="${MOCKS:-http://localhost:4000}"
export DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@localhost:5440/event}"
PROMOTER="${PROMOTER:-smoke-promoter}"
PORTO_500=11111111-1111-4111-8111-111111111111
LISBON_2000=22222222-2222-4222-8222-222222222222
cd "$(dirname "$0")/.."

pretty() { if command -v jq >/dev/null 2>&1; then jq . 2>/dev/null || cat; else cat; fi; }

# call <title> <curl args...>: prints the request, the status, the elapsed time and the body.
call() {
  local title="$1"; shift
  echo; echo "=== $title"
  local out; out="$(curl -s -o /tmp/smoke-body.$$ -w '%{http_code} %{time_total}s' "$@")"
  echo "status: ${out% *}   time: ${out#* }"
  pretty < /tmp/smoke-body.$$; echo
  rm -f /tmp/smoke-body.$$
}
fault() { curl -s -X PUT "$MOCKS/__mock/faults/places" -H 'content-type: application/json' -d "$1" >/dev/null; echo "[mock] places fault -> $1"; }
trap 'fault "{\"mode\":\"ok\"}" >/dev/null 2>&1' EXIT

echo "Seeding a DRAFT owned by '$PROMOTER' (maxTickets 100)..."
EVENT_ID="$(npx tsx scripts/seed-draft.ts "$PROMOTER" 100 | tail -n 1)" || { echo "seed failed"; exit 1; }
echo "eventId: $EVENT_ID"
H=(-H "X-User-Id: $PROMOTER")
J=(-H 'content-type: application/json')

fault '{"mode":"ok"}'
call "1. requestPlaces (all venues that fit 100 people)" "${H[@]}" "$API/events/$EVENT_ID/places"
call "2. requestPlaces?city=Porto" "${H[@]}" "$API/events/$EVENT_ID/places?city=Porto"
call "3. bookPlace: first booking (Coliseu do Porto)" -X PUT "${H[@]}" "${J[@]}" -d "{\"placeId\":\"$PORTO_500\"}" "$API/events/$EVENT_ID/place"
call "   what the Places mock holds for the event" "$MOCKS/places/bookings?eventId=$EVENT_ID"
call "4. bookPlace: rebooking (Altice Arena); the old booking is replaced" -X PUT "${H[@]}" "${J[@]}" -d "{\"placeId\":\"$LISBON_2000\"}" "$API/events/$EVENT_ID/place"
call "   what the Places mock holds now" "$MOCKS/places/bookings?eventId=$EVENT_ID"
call "5. another user -> 403" -H 'X-User-Id: intruder' "$API/events/$EVENT_ID/places"

fault '{"mode":"fail"}'
call "6. Places failing -> 503" "${H[@]}" "$API/events/$EVENT_ID/places"
echo; echo "=== repeated failures until the circuit breaker opens (>= 50% errors over >= 5 calls in 10 s)"
for i in $(seq 2 14); do
  printf 'call %2d: ' "$i"
  curl -s -o /dev/null -w '%{http_code} in %{time_total}s\n' "${H[@]}" "$API/events/$EVENT_ID/places"
done
fault '{"mode":"ok"}'
call "7. Places healthy again, but the breaker is open -> 503 without calling Places" "${H[@]}" "$API/events/$EVENT_ID/places"
echo "(waiting 11 s for the breaker to try Places again)"; sleep 11
call "8. breaker closed again -> 200" "${H[@]}" "$API/events/$EVENT_ID/places"

fault '{"mode":"slow","delayMs":6000}'
call "9. Places slower than the 3 s client timeout -> 503 after ~3 s" "${H[@]}" "$API/events/$EVENT_ID/places"
fault '{"mode":"ok"}'
echo; echo "Done. eventId $EVENT_ID (the mock keeps its bookings until it is restarted)."

#!/usr/bin/env bash
# End-to-end scenario across Group 2 (events) and Group 5 (Places, their real service), through Group 4's
# Gateway, with Group 4's tokens and broker (rubric: Integration, end-to-end scenario; issue #39).
# Run from deploy/integration after `docker compose up -d --build --wait`. Every request goes through the
# Gateway; each numbered step prints the call, the status and what to look at.
#   GATEWAY=http://localhost:8080
set -uo pipefail
cd "$(dirname "$0")"
GATEWAY="${GATEWAY:-http://localhost:8080}"
PASSWORD='E2e-scenario-Passw0rd!'
RUN="$(date +%s)-$RANDOM"
BODY=$(mktemp)
trap 'rm -f "$BODY"' EXIT

die() { echo "FAILED: $*" >&2; [ -s "$BODY" ] && echo "  body: $(cat "$BODY")" >&2; exit 1; }
step() { printf '\n=== %s\n' "$*"; }
# call <expected status> <description> <curl args...>: prints the status and fails the run on another one.
call() {
  local expected="$1" what="$2"; shift 2
  STATUS=$(curl -s -o "$BODY" -w '%{http_code}' "$@")
  printf '%s -> %s\n' "$what" "$STATUS"
  [ "$STATUS" = "$expected" ] || die "$what: expected $expected, got $STATUS"
}
field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$BODY" | head -1; }
JSON=(-H 'content-type: application/json')

# A Group 4 account with extra roles: register, grant (Group 4's own grantRole task), then log in so the
# token carries the roles. Prints the access token.
account() { # account <email> <role>
  curl -s "${JSON[@]}" -X POST "$GATEWAY/users/register" \
    -d "{\"name\":\"E2E $2\",\"email\":\"$1\",\"password\":\"$PASSWORD\"}" >/dev/null
  docker compose exec -T users node -e \
    "require('./src/index.js').handler({task:'grantRole',email:'$1',add:['$2']}).then(r=>{if(r&&r.error){console.error(r.error);process.exit(1)}})" \
    >/dev/null || die "grantRole $2 for $1"
  curl -s "${JSON[@]}" -X POST "$GATEWAY/users/login" -d "{\"email\":\"$1\",\"password\":\"$PASSWORD\"}" |
    sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p'
}
# roles <token>: the roles claim (payload is base64url JSON).
roles() {
  local p; p="$(cut -d. -f2 <<<"$1" | tr '_-' '/+')"
  while [ $(( ${#p} % 4 )) -ne 0 ]; do p="$p="; done
  base64 -d <<<"$p" 2>/dev/null | sed -n 's/.*"roles":"\{0,1\}\([^"]*\)".*/\1/p'
}
# A valid Portuguese NIF (modulo-11 check digit), different on every run.
nif() {
  local d="2$(printf '%07d' $(( (RANDOM * 32768 + RANDOM) % 10000000 )))" s=0 i
  for i in 0 1 2 3 4 5 6 7; do s=$(( s + ${d:i:1} * (9 - i) )); done
  local c=$(( 11 - s % 11 )); [ "$c" -ge 10 ] && c=0
  echo "$d$c"
}
# logs_with <service> <text...>: that service's log lines containing every text (in any order).
logs_with() {
  local svc="$1"; shift
  local lines; lines="$(docker compose logs --no-log-prefix "$svc" 2>/dev/null)"
  for t in "$@"; do lines="$(grep -F -- "$t" <<<"$lines")"; done
  printf '%s\n' "$lines" | grep . | tail -1
}

step "0. Setup: two Group 4 accounts, a venue at Group 5, the promoter registered with us"
PROMOTER_TOKEN="$(account "e2e-promoter-$RUN@example.org" promoter)"
MANAGER_TOKEN="$(account "e2e-venue-manager-$RUN@example.org" venue-manager)"
[ -n "$PROMOTER_TOKEN" ] && [ -n "$MANAGER_TOKEN" ] || die "Group 4 login gave no token"
echo "promoter token roles: $(roles "$PROMOTER_TOKEN")   venue manager token roles: $(roles "$MANAGER_TOKEN")"
P=(-H "Authorization: Bearer $PROMOTER_TOKEN")
M=(-H "Authorization: Bearer $MANAGER_TOKEN")
call 201 "Group 5  POST /venues (venue manager)" "${M[@]}" "${JSON[@]}" -X POST "$GATEWAY/venues" -d '{
  "name":"E2E Hall '"$RUN"'","address":{"street":"Rua do Teste 1","postalCode":"4000-001","city":"Porto"},
  "coordinates":{"latitude":41.15,"longitude":-8.61},"capacity":800,"area":1200,"pricePerDay":"900.00",
  "type":"auditorium","images":[],"equipment":[],"rooms":[]}'
VENUE_ID="$(field id)"; [ -n "$VENUE_ID" ] || die "no venue id"
echo "venue $VENUE_ID (Porto, 800 seats)"
call 201 "Group 2  POST /promoters (registerPromoter)" "${P[@]}" "${JSON[@]}" -X POST "$GATEWAY/promoters" \
  -d "{\"taxId\":\"$(nif)\",\"contactEmail\":\"e2e-promoter-$RUN@example.org\"}"

step "1. The promoter creates an event (Group 2, sync call to our promoter service)"
DAY="$(date -u -d "+$(( 400 + RANDOM % 3000 )) days" +%F)"
call 201 "Group 2  POST /events" "${P[@]}" "${JSON[@]}" -X POST "$GATEWAY/events" -d "{
  \"title\":\"E2E concert $RUN\",\"description\":\"End-to-end scenario\",\"category\":\"MUSIC\",\"maxTickets\":500,
  \"startDateTime\":\"${DAY}T20:00:00Z\",\"endDateTime\":\"${DAY}T23:00:00Z\"}"
EVENT_ID="$(field eventId)"; echo "event $EVENT_ID, DRAFT, on $DAY"

step "2. The promoter asks for places: Group 2 calls Group 5 GET /venues (sync)"
call 200 "Group 2  GET /events/{id}/places?city=Porto" "${P[@]}" "$GATEWAY/events/$EVENT_ID/places?city=Porto"
grep -q "$VENUE_ID" "$BODY" || die "the new venue is not among the places"
echo "the venue created at Group 5 is offered"

step "3. The promoter books it: Group 2 calls Group 5 POST /bookings (sync)"
call 200 "Group 2  PUT /events/{id}/place" "${P[@]}" "${JSON[@]}" -X PUT "$GATEWAY/events/$EVENT_ID/place" \
  -d "{\"placeId\":\"$VENUE_ID\"}"
BOOKING_ID="$(field reservationId)"; echo "booking $BOOKING_ID at $(field placeName), $(field city)"

step "4. The promoter publishes it: EventPublished -> exchange 'events', routing key 'EventPublished'"
call 204 "Group 2  POST /events/{id}/publish" "${P[@]}" -X POST "$GATEWAY/events/$EVENT_ID/publish"

step "5. The venue manager cancels the booking at Group 5: BookingCancelled -> exchange 'places'"
call 204 "Group 5  DELETE /venues/{venueId}/bookings/{bookingId} (venue manager)" "${M[@]}" -X DELETE \
  "$GATEWAY/venues/$VENUE_ID/bookings/$BOOKING_ID"

step "6. Group 2's worker consumes it (queue g2.event-service.booking-cancelled) and cancels the event"
STATUS_NOW=""
for _ in $(seq 1 30); do
  STATUS_NOW="$(curl -s "${P[@]}" "$GATEWAY/events/$EVENT_ID" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p')"
  [ "$STATUS_NOW" = CANCELLED ] && break
  sleep 1
done
echo "Group 2  GET /events/{id} -> status $STATUS_NOW"
[ "$STATUS_NOW" = CANCELLED ] || die "the event was not cancelled"

step "7. Evidence: the same messages on both sides of Group 4's broker"
PUBLISHED="$(logs_with g5-places '"type":"BookingCancelled"' 'Published outbox message' | tail -1)"
MESSAGE_ID="$(sed -n 's/.*"messageId":"\([^"]*\)".*/\1/p' <<<"$PUBLISHED")"
echo "Group 5 published BookingCancelled: messageId $MESSAGE_ID"
HANDLED="$(logs_with g2-event-worker 'BookingCancelled handled' "$MESSAGE_ID" "$BOOKING_ID")"
[ -n "$HANDLED" ] || die "no worker log line for BookingCancelled $MESSAGE_ID"
echo "Group 2 worker handled that messageId: $(sed -n 's/.*"result":"\([^"]*\)".*/result \1/p' <<<"$HANDLED")"
docker compose exec -T g2-event-db psql -U postgres -d event -tA -F ' | ' -c \
  "SELECT type, published_at FROM outbox WHERE payload->'payload'->>'eventId' = '$EVENT_ID' ORDER BY occurred_at" |
  sed 's/^/Group 2 outbox, published on exchange events: /'
CONSUMED=""
for _ in $(seq 1 10); do
  CONSUMED="$(logs_with g5-places 'EventCancelled' "$EVENT_ID")"; [ -n "$CONSUMED" ] && break; sleep 1
done
[ -n "$CONSUMED" ] || die "Group 5 did not consume our EventCancelled"
echo "Group 5 consumed our EventCancelled: $(sed -n 's/.*"msg":"\([^"]*\)".*/\1/p' <<<"$CONSUMED")"
printf '\nend-to-end scenario: all steps passed\n'

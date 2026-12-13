#!/usr/bin/env bash
# Demo helper for docs/demo.md: one subcommand per demo step, against the local stack
# (`docker compose up -d --build --wait`). Requests go through our edge proxy, the entry point of Group 4's
# Gateway; the mocks stand in for Groups 1, 3, 4 (tokens) and 5. Each step creates the data it needs.
#
#   scripts/demo.sh seed              a promoter and events in DRAFT, DRAFT with a place, PUBLISHED, CANCELLED
#   scripts/demo.sh flow              registerPromoter, createEvent, requestPlaces, bookPlace, publish, postpone
#   scripts/demo.sh security          401 (no token), 403 (client), 403 (not the owner), 200 (owner)
#   scripts/demo.sh architecture      services running, a command and a query, a sync call, data from Places
#   scripts/demo.sh cancel-booking    Places cancels a booking: BookingCancelled -> event CANCELLED -> EventCancelled
#   scripts/demo.sh breaker           Places failing: 503, breaker opens, Places back, breaker closes
#   scripts/demo.sh timeout           Places slower than the 3 s client timeout: 503 after ~3 s
#   scripts/demo.sh fallback          Places down: the owner still reads the event, with the stored place copy
#   scripts/demo.sh fault ok|fail|slow [delayMs]   set the Places mock by hand
#   scripts/demo.sh traffic [seconds] mixed traffic for the dashboard (200, 401, 403, 404, 503), default 60 s
#   eval "$(scripts/demo.sh token)"   tokens and event ids in the shell, to call any operation by hand
#
# Env: EDGE=http://localhost:8000  MOCKS=http://localhost:4000
set -euo pipefail
cd "$(dirname "$0")/.."

EDGE="${EDGE:-http://localhost:8000}"
MOCKS="${MOCKS:-http://localhost:4000}"
# The promoter of the demo (a UUID: it becomes the `sub` of the token, so the event owner).
PROMOTER="${PROMOTER:-3b241101-e2bb-4255-8caf-4136c566a962}"
OTHER_PROMOTER=7c9e6679-7425-40de-944b-e07fc1f90ae7
# A valid NIF (modulo-11 check digit) used only by the demo promoter.
PROFILE='{"taxId":"245000003","contactEmail":"promoter@demo.example"}'
PORTO_500=11111111-1111-4111-8111-111111111111
BODY="$(mktemp)"
trap 'rm -f "$BODY"' EXIT

die() { echo "error: $*" >&2; exit 1; }
pretty() { if command -v jq >/dev/null 2>&1; then jq . 2>/dev/null || cat; else cat; fi; }

# req <curl args...>: sets STATUS and leaves the body in $BODY.
req() { STATUS="$(curl -s -o "$BODY" -w '%{http_code}' "$@")"; }
# call <title> <curl args...>: prints the step, the status, the time taken and the body.
call() {
  local title="$1"; shift
  local out
  out="$(curl -s -o "$BODY" -w '%{http_code} %{time_total}' "$@")"
  STATUS="${out% *}"
  echo; echo "=== $title"
  echo "status: $STATUS   time: ${out#* }s"
  [ -s "$BODY" ] && { pretty < "$BODY"; echo; }
  return 0
}
field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$BODY"; }

# token <roles-json> [sub]: a token from the mocks' stand-in for Group 4's Users service.
token() {
  curl -s -X POST "$MOCKS/users/token" -H 'content-type: application/json' \
    -d "{\"sub\":\"${2:-$PROMOTER}\",\"roles\":$1}" | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p'
}
# roles <token>: the roles claim of a token (the payload is base64url JSON; roles is a comma string, as at Group 4).
roles() {
  local p; p="$(cut -d. -f2 <<<"$1" | tr '_-' '/+')"
  while [ $(( ${#p} % 4 )) -ne 0 ]; do p="$p="; done
  base64 -d <<<"$p" 2>/dev/null | sed -n 's/.*"roles":"\([^"]*\)".*/\1/p'
}
places_fault() {
  local body="{\"mode\":\"$1\"${2:+,\"delayMs\":$2}}"
  curl -s -X PUT "$MOCKS/__mock/faults/places" -H 'content-type: application/json' -d "$body" >/dev/null
  echo "[mock] Places -> $body"
}

auth() { AUTH=(-H "Authorization: Bearer $(token '["client","promoter"]')"); }
JSON=(-H 'content-type: application/json')

# The demo promoter's profile; `already-promoter` means an earlier run registered it, which is fine.
register_promoter() {
  req -X POST "${AUTH[@]}" "${JSON[@]}" -d "$PROFILE" "$EDGE/promoters"
  [ "$STATUS" = 201 ] || grep -q 'already-promoter' "$BODY" ||
    die "registerPromoter answered $STATUS: $(cat "$BODY")"
}
# new_event [title]: creates a DRAFT on random future days (so runs never clash at the Places mock); sets EVENT_ID.
new_event() {
  local offset=$(( 400 + RANDOM % 3000 ))
  local day; day="$(date -u -d "+$offset days" +%F)"
  req -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"title\":\"${1:-Demo concert}\",\"description\":\"Demo\",\"category\":\"MUSIC\",\"maxTickets\":100,\"startDateTime\":\"${day}T20:00:00Z\",\"endDateTime\":\"${day}T23:00:00Z\"}" \
    "$EDGE/events"
  [ "$STATUS" = 201 ] || die "createEvent answered $STATUS: $(cat "$BODY")"
  EVENT_ID="$(field eventId)"
}
book() {
  req -X PUT "${AUTH[@]}" "${JSON[@]}" -d "{\"placeId\":\"$PORTO_500\"}" "$EDGE/events/$1/place"
  [ "$STATUS" = 200 ] || die "bookPlace answered $STATUS: $(cat "$BODY")"
}
publish() {
  req -X POST "${AUTH[@]}" "$EDGE/events/$1/publish"
  [ "$STATUS" = 204 ] || die "publishEvent answered $STATUS: $(cat "$BODY")"
}
# status_of <eventId>: the status from getEventDetails (a public read: it never calls Places).
status_of() {
  curl -s "$EDGE/events/$1" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p'
}
# logs_with [--prefix] <text> <service...>: the log lines of those services that contain <text> (waits for
# the flush). With --prefix each line keeps the name of the service that wrote it.
logs_with() {
  local prefix=--no-log-prefix out="" i
  [ "$1" = --prefix ] && { prefix=; shift; }
  local text="$1"; shift
  for i in $(seq 1 10); do
    out="$(docker compose logs $prefix "$@" 2>/dev/null | grep -F "$text" || true)"
    [ -n "$out" ] && break; sleep 1
  done
  echo "${out:-(no log line yet: docker compose logs $* | grep $text)}"
}

cmd_seed() {
  auth; register_promoter
  new_event 'Draft without a place'; local draft="$EVENT_ID"
  new_event 'Draft with a place'; book "$EVENT_ID"; local booked="$EVENT_ID"
  new_event 'Published concert'; book "$EVENT_ID"; publish "$EVENT_ID"; local published="$EVENT_ID"
  new_event 'Cancelled concert'; book "$EVENT_ID"; publish "$EVENT_ID"
  req -X POST "${AUTH[@]}" "${JSON[@]}" -d '{"reason":"Demo cancellation"}' "$EDGE/events/$EVENT_ID/cancel"
  [ "$STATUS" = 204 ] || die "cancelEvent answered $STATUS"
  echo "promoter $PROMOTER"
  printf '%-12s %s\n' DRAFT "$draft" DRAFT+place "$booked" PUBLISHED "$published" CANCELLED "$EVENT_ID"
}

cmd_flow() {
  auth
  call "registerPromoter: POST /promoters -> 201 (409 already-promoter on a second run)" \
    -X POST "${AUTH[@]}" "${JSON[@]}" -d "$PROFILE" "$EDGE/promoters"
  local offset=$(( 400 + RANDOM % 3000 )) day
  day="$(date -u -d "+$offset days" +%F)"
  call "createEvent: POST /events -> 201, a DRAFT owned by the caller" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"title\":\"Demo concert\",\"description\":\"Demo\",\"category\":\"MUSIC\",\"maxTickets\":100,\"startDateTime\":\"${day}T20:00:00Z\",\"endDateTime\":\"${day}T23:00:00Z\"}" \
    "$EDGE/events"
  [ "$STATUS" = 201 ] || die "createEvent failed"
  local id; id="$(field eventId)"
  call "requestPlaces: GET /events/$id/places?city=Porto (Places, Group 5)" "${AUTH[@]}" "$EDGE/events/$id/places?city=Porto"
  call "bookPlace: PUT /events/$id/place (booking with Places)" -X PUT "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"placeId\":\"$PORTO_500\"}" "$EDGE/events/$id/place"
  call "publishEvent: POST /events/$id/publish -> 204, EventPublished in the outbox" -X POST "${AUTH[@]}" \
    "$EDGE/events/$id/publish"
  local next; next="$(date -u -d "$day +1 day" +%F)"
  call "postponeEvent: POST /events/$id/postpone to $next -> 204, rebooked with Places, EventPostponed" \
    -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"newStartDateTime\":\"${next}T20:00:00Z\",\"newEndDateTime\":\"${next}T23:00:00Z\"}" "$EDGE/events/$id/postpone"
  sleep 2 # the worker's relay publishes the outbox every second
  echo; echo "Event $id is $(status_of "$id"). Messages written by the event service:"
  docker compose exec -T event-db psql -U postgres -d event -c \
    "SELECT type, published_at IS NOT NULL AS published FROM outbox WHERE payload->'payload'->>'eventId' = '$id' ORDER BY occurred_at"
}

cmd_security() {
  auth; register_promoter; new_event
  local client other
  client="$(token '["client"]')"
  other="$(token '["client","promoter"]' "$OTHER_PROMOTER")"
  echo "roles of the client token:   $(roles "$client")"
  echo "roles of the promoter token: $(roles "${AUTH[1]#Authorization: Bearer }")"
  call "no token -> 401" "$EDGE/events/$EVENT_ID/places"
  call "client token (no promoter role) -> 403 forbidden-role" -H "Authorization: Bearer $client" \
    "$EDGE/events/$EVENT_ID/places"
  call "another promoter (not the owner) -> 403" -H "Authorization: Bearer $other" "$EDGE/events/$EVENT_ID/places"
  call "the promoter who owns the event -> 200" "${AUTH[@]}" "$EDGE/events/$EVENT_ID/places"
}

cmd_cancel_booking() {
  auth; register_promoter; new_event 'Concert Places will cancel'; book "$EVENT_ID"
  local booking; booking="$(field reservationId)"
  publish "$EVENT_ID"
  echo "Event $EVENT_ID is $(status_of "$EVENT_ID"), booking $booking at Places."
  call "Group 5 (mock) cancels the booking and publishes BookingCancelled on the 'places' exchange" \
    -X POST "${JSON[@]}" -d '{"reason":"Venue closed for repairs"}' "$MOCKS/places/__mock/bookings/$booking/cancel"
  sleep 3
  echo; echo "Event $EVENT_ID is now $(status_of "$EVENT_ID"). Worker log:"
  logs_with "$booking" event-worker | tail -n 1 | pretty
  echo; echo "Messages written by the event service for this event:"
  docker compose exec -T event-db psql -U postgres -d event -c \
    "SELECT type, published_at IS NOT NULL AS published FROM outbox WHERE payload->'payload'->>'eventId' = '$EVENT_ID' ORDER BY occurred_at"
}

cmd_architecture() {
  echo "=== every service of the diagram is running"
  docker compose ps --format 'table {{.Service}}\t{{.Status}}'
  auth; register_promoter
  # A command and a query, each tagged with a request id that the event service forwards to the promoter service.
  local rid; rid="$(cat /proc/sys/kernel/random/uuid)"
  local day; day="$(date -u -d "+$(( 400 + RANDOM % 3000 )) days" +%F)"
  call "command createEvent: POST /events (X-Request-Id $rid)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -H "X-Request-Id: $rid" \
    -d "{\"title\":\"Demo concert\",\"description\":\"Demo\",\"category\":\"MUSIC\",\"maxTickets\":100,\"startDateTime\":\"${day}T20:00:00Z\",\"endDateTime\":\"${day}T23:00:00Z\"}" \
    "$EDGE/events"
  [ "$STATUS" = 201 ] || die "createEvent failed"
  local id; id="$(field eventId)"
  echo "Handled by event-api, which first asks promoter-api synchronously whether the caller is a promoter."
  echo "Both log the same request id (REST call GET /promoters/{id} on the internal listener):"
  logs_with --prefix "$rid" event-api promoter-api | grep '"method"' |
    sed -E 's/^([a-z-]+)-[0-9]+ +\| .*"method":"([A-Z]+)","url":"([^"]+)","status":([0-9]+).*/  \1: \2 \3 -> \4/'
  call "query getPromoterProfile: GET /promoters/$PROMOTER (handled by promoter-api)" "${AUTH[@]}" \
    "$EDGE/promoters/$PROMOTER"
  book "$id"
  echo; echo "=== data owned by Places: the booking id, and the place name and city copied into our event"
  pretty < "$BODY"; echo
  call "getEventDetails as the owner: placeName and city come from Places, refreshed on owner reads" \
    "${AUTH[@]}" "$EDGE/events/$id"
}

cmd_fallback() {
  auth; register_promoter; new_event 'Concert read while Places is down'; book "$EVENT_ID"
  trap 'places_fault ok >/dev/null; rm -f "$BODY"' EXIT
  call "Places healthy: the owner's read refreshes the place copy from Places" "${AUTH[@]}" "$EDGE/events/$EVENT_ID"
  places_fault fail
  call "Places failing: the owner still gets 200, with the stored place copy" "${AUTH[@]}" "$EDGE/events/$EVENT_ID"
  places_fault ok
  echo "event-api log:"
  logs_with "$EVENT_ID" event-api | grep 'stored place copy' | tail -n 1 | pretty
  echo "In Grafana, row Resilience: 'Fallbacks (last 5 min)' goes up (Prometheus scrapes every 5 s)."
}

# Prints shell assignments for calling any operation by hand: eval "$(scripts/demo.sh token)".
cmd_token() {
  auth; register_promoter
  new_event 'Draft for manual calls' >/dev/null; local draft="$EVENT_ID"
  new_event 'Published for manual calls' >/dev/null; book "$EVENT_ID"; publish "$EVENT_ID"
  echo "export EDGE='$EDGE'"
  echo "export TOKEN='${AUTH[1]#Authorization: Bearer }'"
  echo "export CLIENT_TOKEN='$(token '["client"]')'"
  echo "export PROMOTER_ID='$PROMOTER'"
  echo "export DRAFT_ID='$draft'"
  echo "export EVENT_ID='$EVENT_ID'"
}

cmd_breaker() {
  auth; register_promoter; new_event
  trap 'places_fault ok >/dev/null; rm -f "$BODY"' EXIT
  # The breaker judges the last 10 s: successful Places calls of earlier steps would dilute the failures.
  echo "(waiting 10 s so the breaker's window holds only this step's calls)"; sleep 10
  places_fault fail
  call "Places failing -> 503 dependency-unavailable" "${AUTH[@]}" "$EDGE/events/$EVENT_ID/places"
  echo; echo "=== repeated failures: the breaker opens at >= 50% errors over >= 5 calls in 10 s"
  for i in $(seq 2 10); do
    printf 'call %2d: ' "$i"
    curl -s -o /dev/null -w '%{http_code} in %{time_total}s\n' "${AUTH[@]}" "$EDGE/events/$EVENT_ID/places"
  done
  places_fault ok
  call "Places healthy again, breaker still open -> 503 without calling Places" "${AUTH[@]}" \
    "$EDGE/events/$EVENT_ID/places"
  echo "(waiting 11 s: after the 10 s reset timeout the breaker lets one call through)"; sleep 11
  call "breaker closed again -> 200" "${AUTH[@]}" "$EDGE/events/$EVENT_ID/places"
}

cmd_timeout() {
  auth; register_promoter; new_event
  trap 'places_fault ok >/dev/null; rm -f "$BODY"' EXIT
  places_fault slow 6000
  call "Places answers after 6 s, the client gives up after 3 s -> 503" "${AUTH[@]}" "$EDGE/events/$EVENT_ID/places"
  places_fault ok
  echo; echo "In Grafana: panel 'Slow requests (> 1 s)', open the trace: the call to Places is the 3 s span."
}

cmd_traffic() {
  local seconds="${1:-60}" end=$(( SECONDS + ${1:-60} )) i=0
  auth; register_promoter; new_event
  local client; client="$(token '["client"]')"
  trap 'places_fault ok >/dev/null; rm -f "$BODY"' EXIT
  echo "Sending traffic for $seconds s (Places fails during the middle third, so some 503s)..."
  while [ "$SECONDS" -lt "$end" ]; do
    local left=$(( end - SECONDS ))
    if [ "$left" -lt $(( seconds * 2 / 3 )) ] && [ "$left" -gt $(( seconds / 3 )) ]; then
      [ "${failing:-}" = 1 ] || { places_fault fail; failing=1; }
    elif [ "${failing:-}" = 1 ]; then
      places_fault ok; failing=0
    fi
    curl -s -o /dev/null "${AUTH[@]}" "$EDGE/events/$EVENT_ID/places"                  # 200 (503 while failing)
    curl -s -o /dev/null "$EDGE/events/$EVENT_ID/places"                               # 401
    curl -s -o /dev/null -H "Authorization: Bearer $client" "$EDGE/events/$EVENT_ID/places" # 403
    curl -s -o /dev/null "${AUTH[@]}" "$EDGE/events/00000000-0000-4000-8000-000000000000/places" # 404
    curl -s -o /dev/null "${AUTH[@]}" "$EDGE/promoters/$PROMOTER"                      # promoter-api 200
    curl -s -o /dev/null "${AUTH[@]}" "$EDGE/promoters/$OTHER_PROMOTER"                # promoter-api 404
    i=$(( i + 6 )); sleep 0.5
  done
  echo "Sent $i requests."
}

case "${1:-}" in
  seed) cmd_seed ;;
  flow) cmd_flow ;;
  security) cmd_security ;;
  architecture) cmd_architecture ;;
  cancel-booking) cmd_cancel_booking ;;
  breaker) cmd_breaker ;;
  timeout) cmd_timeout ;;
  fallback) cmd_fallback ;;
  token) cmd_token ;;
  fault) [ -n "${2:-}" ] || die "usage: $0 fault ok|fail|slow [delayMs]"; places_fault "$2" "${3:-}" ;;
  traffic) cmd_traffic "${2:-60}" ;;
  *) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac

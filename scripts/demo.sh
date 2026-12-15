#!/usr/bin/env bash
# The demo, one subcommand per step, against the integrated system (deploy/integration: Group 4's Gateway,
# Users and broker, Group 5's real Places, our subsystem). Start it first:
#   cd deploy/integration && docker compose up -d --build --wait
# Every request goes through Group 4's Gateway with a token from Group 4's /users/login. Failures are real:
# Group 5's Places container is stopped or paused. Each step creates the data it needs, so steps repeat.
#
#   scripts/demo.sh seed              a promoter and events in DRAFT, DRAFT with a place, PUBLISHED, CANCELLED
#   scripts/demo.sh flow              registerPromoter, createEvent, requestPlaces, bookPlace, publish, postpone
#   scripts/demo.sh op <operationId>  any operation of the report, then its answer checked against openapi/*.yaml
#   scripts/demo.sh security          two logins and their roles; 401 (no token), 403 (role), 403 (owner), 200
#   scripts/demo.sh cancel-booking    Group 5 cancels a booking: BookingCancelled -> event CANCELLED -> EventCancelled
#   scripts/demo.sh breaker           Places stopped: 503, breaker opens; Places back, breaker closes -> 200
#   scripts/demo.sh timeout           Places paused (hangs): our client gives up after 2 s -> 503
#   scripts/demo.sh fallback          Places stopped: the owner still reads the event, with the stored place copy
#   scripts/demo.sh traffic [seconds] k6 traffic for the dashboard, Places stopped in the middle third (default 60)
#   scripts/demo.sh architecture      services running, a command and a query, a sync call, data from Places
#   scripts/demo.sh places-up         restarts Places if a step was interrupted
#   eval "$(scripts/demo.sh token)"   tokens and ids in the shell, to call any operation by hand
#
# Env: GATEWAY=http://localhost:8080
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/deploy/integration" # every `docker compose` below is the integrated system

GATEWAY="${GATEWAY:-http://localhost:8080}"
PASSWORD='Demo-Passw0rd!'
# Fixed accounts at Group 4's Users service, so the demo promoter owns the same events across runs.
PROMOTER_EMAIL=demo-promoter@example.org
OTHER_EMAIL=demo-other-promoter@example.org
CLIENT_EMAIL=demo-client@example.org
MANAGER_EMAIL=demo-venue-manager@example.org
# A valid NIF (modulo-11 check digit) used only by the demo promoter.
PROFILE='{"taxId":"245000003","contactEmail":"promoter@demo.example"}'
BODY="$(mktemp)"
trap 'rm -f "$BODY"' EXIT
JSON=(-H 'content-type: application/json')

die() {
  echo "error: $*" >&2
  exit 1
}
uuid() {
  local h
  h="$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')"
  echo "${h:0:8}-${h:8:4}-4${h:13:3}-8${h:17:3}-${h:20:12}"
}
pretty() { if command -v jq >/dev/null 2>&1; then jq . 2>/dev/null || cat; else cat; fi; }
field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$BODY" | head -1; }
# req <curl args...>: sets STATUS and leaves the body in $BODY.
req() { STATUS="$(curl -s -o "$BODY" -w '%{http_code}' "$@")"; }
# call <title> <curl args...>: prints the step, the status, the time taken and the body.
call() {
  local title="$1"
  shift
  local out
  out="$(curl -s -o "$BODY" -w '%{http_code} %{time_total}' "$@")"
  STATUS="${out% *}"
  echo
  echo "=== $title"
  echo "status: $STATUS   time: ${out#* }s"
  [ -s "$BODY" ] && {
    pretty <"$BODY"
    echo
  }
  return 0
}
# A random future day, so runs never clash at Places.
future_day() { date -u -d "+$((400 + RANDOM % 3000)) days" +%F; }

# ----- Group 4: accounts and tokens -----

# claim <token> <name>: a claim of the token (the payload is base64url JSON; roles is a comma string).
claim() {
  local p
  p="$(cut -d. -f2 <<<"$1" | tr '_-' '/+')"
  while [ $((${#p} % 4)) -ne 0 ]; do p="$p="; done
  base64 -d <<<"$p" 2>/dev/null | sed -n "s/.*\"$2\":\"\{0,1\}\([^\",]*\(,[^\"]*\)\{0,1\}\)\"\{0,1\}.*/\1/p"
}
login() {
  curl -s "${JSON[@]}" -X POST "$GATEWAY/users/login" -d "{\"email\":\"$1\",\"password\":\"$PASSWORD\"}" |
    sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p'
}
# account <email> [role]: registers the user at Group 4 (once), grants the role with Group 4's own grantRole
# task if the token lacks it, logs in and prints the access token.
account() {
  curl -s -o /dev/null "${JSON[@]}" -X POST "$GATEWAY/users/register" \
    -d "{\"name\":\"Demo ${2:-client}\",\"email\":\"$1\",\"password\":\"$PASSWORD\"}"
  local t
  t="$(login "$1")"
  [ -n "$t" ] || die "Group 4 login failed for $1 (is the integrated system up?)"
  if [ -n "${2:-}" ] && ! grep -qw "$2" <<<"$(claim "$t" roles)"; then
    docker compose exec -T users node -e \
      "require('./src/index.js').handler({task:'grantRole',email:'$1',add:['$2']}).then(r=>{if(r&&r.error){console.error(r.error);process.exit(1)}})" \
      >/dev/null || die "grantRole $2 for $1"
    t="$(login "$1")"
  fi
  echo "$t"
}
promoter_auth() {
  [ -n "${TOKEN:-}" ] || TOKEN="$(account "$PROMOTER_EMAIL" promoter)"
  AUTH=(-H "Authorization: Bearer $TOKEN")
  PROMOTER_ID="$(claim "$TOKEN" sub)"
}

# ----- Group 5: a venue, and Places' container -----

# new_venue: the venue manager creates a venue in Porto at Group 5; sets VENUE_ID.
new_venue() {
  local manager
  manager="$(account "$MANAGER_EMAIL" venue-manager)"
  req -X POST -H "Authorization: Bearer $manager" "${JSON[@]}" "$GATEWAY/venues" -d '{
    "name":"Demo Hall '"$RANDOM"'","address":{"street":"Rua do Demo 1","postalCode":"4000-001","city":"Porto"},
    "coordinates":{"latitude":41.15,"longitude":-8.61},"capacity":800,"area":1200,"pricePerDay":"900.00",
    "type":"auditorium","images":[],"equipment":[],"rooms":[]}'
  [ "$STATUS" = 201 ] || die "Group 5 POST /venues answered $STATUS: $(cat "$BODY")"
  VENUE_ID="$(field id)"
}
places_down() {
  docker compose stop g5-places >/dev/null 2>&1
  echo "[docker] Group 5's Places stopped"
}
places_up() {
  docker compose unpause g5-places >/dev/null 2>&1 || true
  # After a pause the healthcheck has marked Places unhealthy, and `up --wait` fails at once on an unhealthy
  # container instead of waiting for it to recover (one 5 s healthcheck later). So try again for up to 60 s.
  local attempt
  for attempt in $(seq 1 30); do
    if docker compose up -d --wait g5-places >/dev/null 2>&1; then
      echo "[docker] Group 5's Places running and healthy"
      return
    fi
    sleep 2
  done
  die "Places did not come back healthy"
}
restore_places_on_exit() { trap 'places_up >/dev/null; rm -f "$BODY"' EXIT; }

# ----- Group 2 -----

register_promoter() {
  req -X POST "${AUTH[@]}" "${JSON[@]}" -d "$PROFILE" "$GATEWAY/promoters"
  [ "$STATUS" = 201 ] || grep -q 'already-promoter' "$BODY" ||
    die "registerPromoter answered $STATUS: $(cat "$BODY")"
}
event_body() { # event_body <title> <day>
  echo "{\"title\":\"$1\",\"description\":\"Demo\",\"category\":\"MUSIC\",\"maxTickets\":100,\"startDateTime\":\"${2}T20:00:00Z\",\"endDateTime\":\"${2}T23:00:00Z\"}"
}
# new_event [title]: a DRAFT owned by the demo promoter; sets EVENT_ID and DAY.
new_event() {
  DAY="$(future_day)"
  req -X POST "${AUTH[@]}" "${JSON[@]}" -d "$(event_body "${1:-Demo concert}" "$DAY")" "$GATEWAY/events"
  [ "$STATUS" = 201 ] || die "createEvent answered $STATUS: $(cat "$BODY")"
  EVENT_ID="$(field eventId)"
}
book() { # book <eventId>: books VENUE_ID (created if needed); sets BOOKING_ID
  [ -n "${VENUE_ID:-}" ] || new_venue
  req -X PUT "${AUTH[@]}" "${JSON[@]}" -d "{\"placeId\":\"$VENUE_ID\"}" "$GATEWAY/events/$1/place"
  [ "$STATUS" = 200 ] || die "bookPlace answered $STATUS: $(cat "$BODY")"
  BOOKING_ID="$(field reservationId)"
}
publish() {
  req -X POST "${AUTH[@]}" "$GATEWAY/events/$1/publish"
  [ "$STATUS" = 204 ] || die "publishEvent answered $STATUS: $(cat "$BODY")"
}
status_of() { curl -s "$GATEWAY/events/$1" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p'; }
outbox_of() {
  docker compose exec -T g2-event-db psql -U postgres -d event -c \
    "SELECT type, published_at IS NOT NULL AS published FROM outbox WHERE payload->'payload'->>'eventId' = '$1' ORDER BY occurred_at"
}
# logs_with [--prefix] <text> <service...>: log lines of those services containing <text> (waits for the flush).
logs_with() {
  local prefix=--no-log-prefix out="" i
  [ "$1" = --prefix ] && {
    prefix=
    shift
  }
  local text="$1"
  shift
  for i in $(seq 1 10); do
    out="$(docker compose logs $prefix "$@" 2>/dev/null | grep -F "$text" || true)"
    [ -n "$out" ] && break
    sleep 1
  done
  echo "${out:-(no log line yet: docker compose logs $* | grep $text)}"
}
# breaker_state: the event API's own gauge (0 closed, 1 open, 0.5 half-open), read inside its container.
breaker_state() {
  docker compose exec -T g2-event-api wget -qO- localhost:3002/metrics 2>/dev/null |
    sed -n 's/^circuit_breaker_state{dependency="places"} \(.*\)/\1/p'
}

cmd_seed() {
  promoter_auth
  register_promoter
  new_event 'Draft without a place'
  local draft="$EVENT_ID"
  new_event 'Draft with a place'
  book "$EVENT_ID"
  local booked="$EVENT_ID"
  new_event 'Published concert'
  book "$EVENT_ID"
  publish "$EVENT_ID"
  local published="$EVENT_ID"
  new_event 'Cancelled concert'
  book "$EVENT_ID"
  publish "$EVENT_ID"
  req -X POST "${AUTH[@]}" "${JSON[@]}" -d '{"reason":"Demo cancellation"}' "$GATEWAY/events/$EVENT_ID/cancel"
  [ "$STATUS" = 204 ] || die "cancelEvent answered $STATUS"
  echo "promoter $PROMOTER_ID ($PROMOTER_EMAIL), venue $VENUE_ID at Group 5"
  printf '%-12s %s\n' DRAFT "$draft" DRAFT+place "$booked" PUBLISHED "$published" CANCELLED "$EVENT_ID"
}

cmd_flow() {
  promoter_auth
  new_venue
  echo "Group 5: the venue manager created venue $VENUE_ID in Porto"
  call "registerPromoter: POST /promoters -> 201 (409 already-promoter on a second run)" \
    -X POST "${AUTH[@]}" "${JSON[@]}" -d "$PROFILE" "$GATEWAY/promoters"
  local day
  day="$(future_day)"
  call "createEvent: POST /events -> 201, a DRAFT owned by the caller" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "$(event_body 'Demo concert' "$day")" "$GATEWAY/events"
  [ "$STATUS" = 201 ] || die "createEvent failed"
  local id
  id="$(field eventId)"
  call "requestPlaces: GET /events/$id/places?city=Porto (we call Group 5's Places)" "${AUTH[@]}" \
    "$GATEWAY/events/$id/places?city=Porto"
  call "bookPlace: PUT /events/$id/place (booking at Group 5)" -X PUT "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"placeId\":\"$VENUE_ID\"}" "$GATEWAY/events/$id/place"
  call "publishEvent: POST /events/$id/publish -> 204, EventPublished in the outbox" -X POST "${AUTH[@]}" \
    "$GATEWAY/events/$id/publish"
  local next
  next="$(date -u -d "$day +1 day" +%F)"
  call "postponeEvent: POST /events/$id/postpone to $next -> 204, rebooked at Group 5, EventPostponed" \
    -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"newStartDateTime\":\"${next}T20:00:00Z\",\"newEndDateTime\":\"${next}T23:00:00Z\"}" "$GATEWAY/events/$id/postpone"
  sleep 2 # the worker's relay publishes the outbox every second
  echo
  echo "Event $id is $(status_of "$id"). Messages written by the event service:"
  outbox_of "$id"
}

# ----- op: any operation by its operationId, checked against the committed OpenAPI -----

# internal <service> <url> <X-Service-Name>: a call on a service's internal listener (not on the Gateway:
# that listener trusts X-Service-Name, so it is never published). Sets STATUS and BODY.
internal() {
  local out
  out="$(docker compose exec -T "$1" node -e \
    "fetch('$2',{headers:{'X-Service-Name':'$3'}}).then(async r=>{console.log(r.status);console.log(await r.text())})")"
  STATUS="$(head -n1 <<<"$out")"
  tail -n +2 <<<"$out" >"$BODY"
}
# openapi_check <spec> <operationId>: the status is documented for the operation and the body matches the
# documented schema; also lists fields the schema does not name.
openapi_check() {
  (
    cd "$ROOT" && node - "openapi/$1" "$2" "$STATUS" "$BODY" <<'JS'
const [file, opId, status, bodyFile] = process.argv.slice(2);
const fs = require('fs');
const doc = require('yaml').parse(fs.readFileSync(file, 'utf8'));
const Ajv = require('ajv/dist/2020').default;
let op;
for (const item of Object.values(doc.paths)) for (const o of Object.values(item)) if (o && o.operationId === opId) op = o;
if (!op) { console.log(`OpenAPI ${file}: no operation ${opId}`); process.exit(1); }
const res = op.responses[status];
if (!res) { console.log(`OpenAPI ${file} ${opId}: status ${status} is NOT documented (documented: ${Object.keys(op.responses).join(', ')})`); process.exit(1); }
const text = fs.readFileSync(bodyFile, 'utf8').trim();
const content = res.content && Object.entries(res.content)[0];
if (!content) { console.log(`OpenAPI ${file} ${opId}: ${status} documented without a body; body ${text ? 'NOT empty' : 'empty'} ${text ? 'x' : '✓'}`); process.exit(text ? 1 : 0); }
const [type, { schema }] = content;
const name = schema.$ref || '(inline schema)';
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema({ $id: 'doc', components: doc.components });
const fix = (s) => JSON.parse(JSON.stringify(s).replace(/"#\/components\//g, '"doc#/components/'));
const body = JSON.parse(text);
const ok = ajv.validate(fix(schema), body);
const top = schema.$ref ? doc.components.schemas[schema.$ref.split('/').pop()] : schema;
const extra = top.properties && !Array.isArray(body) ? Object.keys(body).filter((k) => !(k in top.properties)) : [];
console.log(`OpenAPI ${file} ${opId}: ${status} documented (${type}); body ${ok ? 'matches' : 'does NOT match'} ${name} ${ok ? '✓' : 'x'}`);
if (!ok) for (const e of ajv.errors) console.log(`  ${e.instancePath || '/'} ${e.message}`);
if (extra.length) console.log(`  fields not in the schema: ${extra.join(', ')}`);
process.exit(ok && !extra.length ? 0 : 1);
JS
  )
}

cmd_op() {
  local op="${1:-}" spec=event-service
  promoter_auth
  register_promoter
  local H="Authorization: Bearer $TOKEN"
  case "$op" in
  findEvents)
    new_event 'Published for findEvents'
    book "$EVENT_ID"
    publish "$EVENT_ID"
    call "findEvents: GET /events?category=MUSIC&city=Porto&limit=5 (public)" "$GATEWAY/events?category=MUSIC&city=Porto&limit=5"
    ;;
  getEventDetails)
    new_event 'Published for getEventDetails'
    book "$EVENT_ID"
    publish "$EVENT_ID"
    call "getEventDetails: GET /events/$EVENT_ID (public: a PUBLISHED event)" "$GATEWAY/events/$EVENT_ID"
    ;;
  listMyEvents)
    new_event 'Published for listMyEvents'
    book "$EVENT_ID"
    publish "$EVENT_ID"
    call "listMyEvents: GET /me/events?status=PUBLISHED" -H "$H" "$GATEWAY/me/events?status=PUBLISHED"
    ;;
  getEventRating)
    new_event 'Published for getEventRating'
    book "$EVENT_ID"
    publish "$EVENT_ID"
    call "getEventRating: GET /events/$EVENT_ID/rating ({} until the event is COMPLETED)" -H "$H" "$GATEWAY/events/$EVENT_ID/rating"
    ;;
  createEvent)
    call "createEvent: POST /events" -X POST -H "$H" "${JSON[@]}" -d "$(event_body 'Created live' "$(future_day)")" "$GATEWAY/events"
    ;;
  updateEvent)
    new_event 'Draft for updateEvent'
    call "updateEvent: PUT /events/$EVENT_ID" -X PUT -H "$H" "${JSON[@]}" \
      -d '{"title":"Renamed live","description":"Updated","category":"MUSIC","maxTickets":80}' "$GATEWAY/events/$EVENT_ID"
    ;;
  deleteEvent)
    new_event 'Draft for deleteEvent'
    call "deleteEvent: DELETE /events/$EVENT_ID (DRAFT only)" -X DELETE -H "$H" "$GATEWAY/events/$EVENT_ID"
    ;;
  requestPlaces)
    new_venue
    new_event 'Draft for requestPlaces'
    call "requestPlaces: GET /events/$EVENT_ID/places?city=Porto (Group 5)" -H "$H" "$GATEWAY/events/$EVENT_ID/places?city=Porto"
    ;;
  bookPlace)
    new_venue
    new_event 'Draft for bookPlace'
    call "bookPlace: PUT /events/$EVENT_ID/place (venue $VENUE_ID at Group 5)" -X PUT -H "$H" "${JSON[@]}" \
      -d "{\"placeId\":\"$VENUE_ID\"}" "$GATEWAY/events/$EVENT_ID/place"
    ;;
  publishEvent)
    new_event 'Draft for publishEvent'
    book "$EVENT_ID"
    call "publishEvent: POST /events/$EVENT_ID/publish" -X POST -H "$H" "$GATEWAY/events/$EVENT_ID/publish"
    ;;
  postponeEvent)
    new_event 'Published for postponeEvent'
    book "$EVENT_ID"
    publish "$EVENT_ID"
    local next
    next="$(date -u -d "$DAY +1 day" +%F)"
    call "postponeEvent: POST /events/$EVENT_ID/postpone to $next" -X POST -H "$H" "${JSON[@]}" \
      -d "{\"newStartDateTime\":\"${next}T20:00:00Z\",\"newEndDateTime\":\"${next}T23:00:00Z\"}" "$GATEWAY/events/$EVENT_ID/postpone"
    ;;
  cancelEvent)
    new_event 'Published for cancelEvent'
    book "$EVENT_ID"
    publish "$EVENT_ID"
    call "cancelEvent: POST /events/$EVENT_ID/cancel" -X POST -H "$H" "${JSON[@]}" -d '{"reason":"Cancelled live"}' "$GATEWAY/events/$EVENT_ID/cancel"
    ;;
  getReviewEligibility)
    new_event 'Published for getReviewEligibility'
    book "$EVENT_ID"
    publish "$EVENT_ID"
    internal g2-event-api "http://localhost:3003/events/review-eligibility?venueId=$VENUE_ID&userId=$PROMOTER_ID" reviews
    echo
    echo "=== getReviewEligibility: GET /events/review-eligibility on the internal listener (X-Service-Name: reviews)"
    echo "status: $STATUS"
    pretty <"$BODY"
    echo
    ;;
  registerPromoter)
    spec=promoter-service
    local email="demo-new-promoter-$RANDOM$RANDOM@example.org" t
    t="$(account "$email" promoter)"
    call "registerPromoter: POST /promoters (new Group 4 user $email)" -X POST -H "Authorization: Bearer $t" "${JSON[@]}" \
      -d "{\"taxId\":\"$(nif)\",\"contactEmail\":\"$email\"}" "$GATEWAY/promoters"
    ;;
  getPromoterProfile)
    spec=promoter-service
    call "getPromoterProfile: GET /promoters/$PROMOTER_ID" -H "$H" "$GATEWAY/promoters/$PROMOTER_ID"
    ;;
  getTaxId)
    spec=promoter-service
    call "getTaxId: GET /promoters/$PROMOTER_ID/tax-id (the promoter's own)" -H "$H" "$GATEWAY/promoters/$PROMOTER_ID/tax-id"
    ;;
  updatePromoterProfile)
    spec=promoter-service
    call "updatePromoterProfile: PUT /promoters/me" -X PUT -H "$H" "${JSON[@]}" \
      -d '{"taxId":"245000003","contactEmail":"promoter@demo.example"}' "$GATEWAY/promoters/me"
    ;;
  *)
    die "usage: $0 op <operationId>; one of: findEvents getEventDetails listMyEvents getEventRating createEvent updateEvent deleteEvent requestPlaces bookPlace publishEvent postponeEvent cancelEvent getReviewEligibility registerPromoter getPromoterProfile getTaxId updatePromoterProfile"
    ;;
  esac
  openapi_check "$spec.yaml" "$op" || true
}
# A valid Portuguese NIF (modulo-11 check digit), different on every call.
nif() {
  local d="2$(printf '%07d' $(((RANDOM * 32768 + RANDOM) % 10000000)))" s=0 i
  for i in 0 1 2 3 4 5 6 7; do s=$((s + ${d:i:1} * (9 - i))); done
  local c=$((11 - s % 11))
  [ "$c" -ge 10 ] && c=0
  echo "$d$c"
}

cmd_security() {
  promoter_auth
  register_promoter
  new_event
  local client other
  client="$(account "$CLIENT_EMAIL")"
  other="$(account "$OTHER_EMAIL" promoter)"
  echo "Two logins at Group 4's Users service (POST /users/login), and the roles each token carries:"
  echo "  $CLIENT_EMAIL   roles: $(claim "$client" roles)"
  echo "  $PROMOTER_EMAIL roles: $(claim "$TOKEN" roles)"
  call "no token -> 401 (refused by Group 4's Gateway)" "$GATEWAY/events/$EVENT_ID/places"
  call "client token (no promoter role) -> 403 forbidden-role (our service)" -H "Authorization: Bearer $client" \
    "$GATEWAY/events/$EVENT_ID/places"
  call "another promoter (not the owner) -> 403 not-event-owner" -H "Authorization: Bearer $other" \
    "$GATEWAY/events/$EVENT_ID/places"
  call "the promoter who owns the event -> 200" "${AUTH[@]}" "$GATEWAY/events/$EVENT_ID/places"
}

cmd_cancel_booking() {
  promoter_auth
  register_promoter
  new_event 'Concert Group 5 will cancel'
  book "$EVENT_ID"
  publish "$EVENT_ID"
  echo "Event $EVENT_ID is $(status_of "$EVENT_ID"), booking $BOOKING_ID at venue $VENUE_ID (Group 5)."
  local manager
  manager="$(account "$MANAGER_EMAIL" venue-manager)"
  call "Group 5: the venue manager cancels the booking; Places publishes BookingCancelled on exchange 'places'" \
    -X DELETE -H "Authorization: Bearer $manager" "$GATEWAY/venues/$VENUE_ID/bookings/$BOOKING_ID"
  local s="" i
  for i in $(seq 1 15); do
    s="$(status_of "$EVENT_ID")"
    [ "$s" = CANCELLED ] && break
    sleep 1
  done
  echo
  echo "Event $EVENT_ID is now $s. Our worker's log (queue g2.event-service.booking-cancelled):"
  logs_with "$BOOKING_ID" g2-event-worker | tail -n 1 | pretty
  echo
  echo "Messages written by the event service for this event (EventCancelled goes back to exchange 'events'):"
  outbox_of "$EVENT_ID"
  echo "Group 5 consumed our EventCancelled:"
  logs_with "$EVENT_ID" g5-places | grep -F EventCancelled | tail -n 1 | pretty
}

# direct_places <eventId>: calls g2-event-api directly (bypassing the Gateway's own breaker).
# Sets STATUS, TIME_TOTAL, and writes the response body to $BODY.
direct_places() {
  local out
  out="$(docker compose exec -T g2-event-api node -e "
    const t0 = performance.now();
    fetch('http://localhost:3002/events/$1/places', { headers: { Authorization: 'Bearer $TOKEN' } })
      .then(async r => {
        const dt = ((performance.now() - t0) / 1000).toFixed(6);
        console.log(r.status + ' ' + dt);
        console.log(await r.text());
      });
  ")"
  local first
  first="$(head -n1 <<<"$out")"
  STATUS="${first% *}"
  TIME_TOTAL="${first#* }"
  tail -n +2 <<<"$out" >"$BODY"
}
call_direct_places() {
  direct_places "$2"
  echo
  echo "=== $1"
  echo "status: $STATUS   time: ${TIME_TOTAL}s"
  [ -s "$BODY" ] && {
    pretty <"$BODY"
    echo
  }
  return 0
}

cmd_breaker() {
  promoter_auth
  register_promoter
  new_event
  restore_places_on_exit
  # The breaker judges the last 10 s: successful Places calls of earlier steps would dilute the failures.
  echo "(waiting 10 s so the breaker's window holds only this step's calls)"
  sleep 10
  places_down
  call_direct_places "Places stopped -> 503 dependency-unavailable" "$EVENT_ID"
  echo
  echo "=== repeated failures: the breaker opens at >= 50% errors over >= 5 calls in 10 s"
  local opened="" state
  for i in $(seq 2 8); do
    printf 'call %2d: ' "$i"
    direct_places "$EVENT_ID"
    echo "$STATUS in ${TIME_TOTAL}s"
    state=$(breaker_state)
    if [ "$state" != "0" ]; then
      opened=$SECONDS
      echo "  -> breaker left closed state (state=$state) after call $i"
      break
    fi
  done
  echo "breaker state for places (0 = closed, 1 = half-open, 2 = open): $(breaker_state)"
  # Fallback: if it never changed during the loop, keep the old behaviour
  : "${opened:=$SECONDS}"
  places_up
  call_direct_places "Places healthy again, breaker still open -> 503 at once, Places not called" "$EVENT_ID"
  echo "breaker state for places (0 = closed, 1 = half-open, 2 = open): $(breaker_state)"

  local wait=$((11 - (SECONDS - opened)))
  [ "$wait" -gt 0 ] || wait=0
  echo "(waiting ${wait} s: after the 10 s reset timeout the breaker lets one call through)"
  sleep "$wait"
  call_direct_places "breaker closed again -> 200" "$EVENT_ID"
  echo "breaker state for places (0 = closed, 1 = half-open, 2 = open): $(breaker_state)"
}

cmd_timeout() {
  promoter_auth
  register_promoter
  new_event
  restore_places_on_exit
  docker compose pause g5-places >/dev/null
  echo "[docker] Group 5's Places paused: it accepts connections, never answers"
  call "Places hangs, our client gives up after 2 s -> 503" "${AUTH[@]}" "$GATEWAY/events/$EVENT_ID/places"
  places_up
  echo
  echo "In Grafana: panel 'Failed or slow requests (traces)', open the trace: the call to Places is the 2 s span."
}

cmd_fallback() {
  promoter_auth
  register_promoter
  new_event 'Concert read while Places is down'
  book "$EVENT_ID"
  restore_places_on_exit
  call "Places running: the owner's read refreshes the place copy from Places" "${AUTH[@]}" "$GATEWAY/events/$EVENT_ID"
  places_down
  call "Places stopped: the owner still gets 200, with the stored place copy" "${AUTH[@]}" "$GATEWAY/events/$EVENT_ID"
  places_up
  echo "event-api log:"
  logs_with "$EVENT_ID" g2-event-api | grep 'stored place copy' | tail -n 1 | pretty
  echo "In Grafana, row Resilience: 'Dependency calls by outcome, and fallbacks' shows the stored-place-copy fallback (Prometheus scrapes every 5 s)."
}

# k6 (load/traffic.js) on the integrated system's network, against the Gateway; Places is stopped during
# the middle third, so the owner reads answer 503 and the breaker opens.
cmd_traffic() {
  local seconds="${1:-60}"
  promoter_auth
  register_promoter
  new_event 'Concert for the traffic'
  local client
  client="$(account "$CLIENT_EMAIL")"
  restore_places_on_exit
  (
    sleep $((seconds / 3))
    places_down
    sleep $((seconds / 3))
    places_up
  ) &
  echo "Sending traffic for $seconds s with k6 (Places stopped during the middle third, so some 503s)..."
  MSYS_NO_PATHCONV=1 docker run --rm --network dcn-integration_default -v "$ROOT/load:/load:ro" \
    -e GATEWAY=http://gateway:8080 -e DURATION="$seconds" -e OWNER_TOKEN="$TOKEN" -e CLIENT_TOKEN="$client" \
    -e PROMOTER_ID="$PROMOTER_ID" -e EVENT_ID="$EVENT_ID" grafana/k6:2.4.0 run /load/traffic.js || true
  wait
}

cmd_architecture() {
  echo "=== every service of the diagram is running (Group 4, Group 5, us; mocks only for Groups 1 and 3)"
  docker compose ps --format 'table {{.Service}}\t{{.Status}}'
  promoter_auth
  register_promoter
  local rid
  rid="$(uuid)"
  call "command createEvent: POST /events (X-Request-Id $rid)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -H "X-Request-Id: $rid" -d "$(event_body 'Demo concert' "$(future_day)")" "$GATEWAY/events"
  [ "$STATUS" = 201 ] || die "createEvent failed"
  local id
  id="$(field eventId)"
  echo "Handled by event-api, which first asks promoter-api synchronously whether the caller is a promoter."
  echo "Both log the same request id (REST call GET /promoters/{id} on the internal listener):"
  logs_with --prefix "$rid" g2-event-api g2-promoter-api | grep '"method"' |
    sed -E 's/^([a-z0-9-]+)-[0-9]+ +\| .*"method":"([A-Z]+)","url":"([^"]+)","status":([0-9]+).*/  \1: \2 \3 -> \4/'
  call "query getPromoterProfile: GET /promoters/$PROMOTER_ID (handled by promoter-api)" "${AUTH[@]}" \
    "$GATEWAY/promoters/$PROMOTER_ID"
  book "$id"
  echo
  echo "=== data owned by Group 5: the booking id, and the place name and city copied into our event"
  pretty <"$BODY"
  echo
  call "getEventDetails as the owner: placeName and city come from Places, refreshed on owner reads" \
    "${AUTH[@]}" "$GATEWAY/events/$id"
}

# Prints shell assignments for calling any operation by hand: eval "$(scripts/demo.sh token)".
cmd_token() {
  promoter_auth
  register_promoter
  new_event 'Draft for manual calls' >/dev/null
  local draft="$EVENT_ID"
  new_event 'Published for manual calls' >/dev/null
  book "$EVENT_ID"
  publish "$EVENT_ID"
  echo "export GATEWAY='$GATEWAY'"
  echo "export TOKEN='$TOKEN'"
  echo "export CLIENT_TOKEN='$(account "$CLIENT_EMAIL")'"
  echo "export PROMOTER_ID='$PROMOTER_ID'"
  echo "export VENUE_ID='$VENUE_ID'"
  echo "export DRAFT_ID='$draft'"
  echo "export EVENT_ID='$EVENT_ID'"
}

case "${1:-}" in
seed) cmd_seed ;;
flow) cmd_flow ;;
op) cmd_op "${2:-}" ;;
security) cmd_security ;;
cancel-booking) cmd_cancel_booking ;;
breaker) cmd_breaker ;;
timeout) cmd_timeout ;;
fallback) cmd_fallback ;;
traffic) cmd_traffic "${2:-60}" ;;
architecture) cmd_architecture ;;
places-up) places_up ;;
token) cmd_token ;;
*)
  sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
  ;;
esac

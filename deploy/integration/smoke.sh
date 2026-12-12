#!/usr/bin/env bash
# Checks the integrated system end to end: Group 4's Gateway -> our edge -> our services, with Group 4's
# tokens and Group 4's broker. Run from deploy/integration after `docker compose up -d --build --wait`.
#   GATEWAY=http://localhost:8080
set -u
cd "$(dirname "$0")"
GATEWAY="${GATEWAY:-http://localhost:8080}"
ID=00000000-0000-4000-8000-000000000000
EMAIL="smoke-$(date +%s)-$RANDOM@example.org"
PASSWORD='Smoke-test-Passw0rd!'
FAILED=0
BODY=$(mktemp); HDRS=$(mktemp)
trap 'rm -f "$BODY" "$HDRS"' EXIT

check() { # check <description> <expected> <actual>
  if [ "$2" = "$3" ]; then echo "OK    $1"; else echo "FAIL  $1 (expected '$2', got '$3')"; FAILED=1; fi
}
req() { STATUS=$(curl -s -o "$BODY" -D "$HDRS" -w '%{http_code}' "$@"); }
json() { curl -s -H 'content-type: application/json' "$@"; }
yesno() { if "$@"; then echo yes; else echo no; fi; }

# 1. Group 4's Gateway refuses a G2 route without a token (it never reaches us).
req "$GATEWAY/events/$ID/places"
check "gateway: GET /events/<id>/places without token -> 401" 401 "$STATUS"

# 2. A user of Group 4's Users service (role client) reaches OUR service through the Gateway and the edge;
#    our service checks the token with Group 4's keys and refuses the role: 403 forbidden-role, problem+json.
json -X POST "$GATEWAY/users/register" -d "{\"name\":\"Smoke Test\",\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" >/dev/null
TOKEN=$(json -X POST "$GATEWAY/users/login" -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" \
  | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')
check "gateway: register + login gives a token" yes "$(yesno test -n "$TOKEN")"
req -H "Authorization: Bearer $TOKEN" "$GATEWAY/events/$ID/places"
check "through gateway + edge, client token -> our 403" 403 "$STATUS"
check "  ... application/problem+json" yes "$(yesno grep -qi '^content-type:.*application/problem+json' "$HDRS")"
check "  ... forbidden-role (token verified with Group 4's keys)" yes "$(yesno grep -q 'forbidden-role' "$BODY")"

# 3. On Group 4's broker, our queue exists and our worker consumes it.
QUEUES=$(docker compose exec -T broker rabbitmqctl -q list_queues name consumers 2>/dev/null)
CONSUMERS=$(printf '%s\n' "$QUEUES" | awk '$1=="g2.event-service.booking-cancelled"{print $2}')
check "broker: g2.event-service.booking-cancelled has 1 consumer" 1 "${CONSUMERS:-none}"
check "broker: its dead-letter queue exists" yes \
  "$(yesno grep -q '^g2.event-service.booking-cancelled.dlq' <<<"$QUEUES")"

[ "$FAILED" = 0 ] && echo "integration smoke: all checks passed" || echo "integration smoke: FAILED"
exit "$FAILED"

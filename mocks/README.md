# mocks

One Express process that fakes Groups 5 (Places), 3 (Tickets), 1 (Reviews) and 4 (Users tokens) for local development, Compose and
tests. Never deployed. State is in memory and resets on restart. The wire shapes are the other side of the
clients in `services/event-service/src/adapters/clients/`.

## Run

```bash
npm run dev -w @group2/mocks        # http://localhost:4000
docker build -f mocks/Dockerfile .  # image used by Compose (port 4000)
```

Point the event service at one prefix per group:

```
PLACES_API_URL=http://localhost:4000/places
TICKETS_API_URL=http://localhost:4000/tickets
REVIEWS_API_URL=http://localhost:4000/reviews
```

(In Compose use `http://mocks:4000/...`.) `GET /health/live` answers 200.

## Endpoints

| Group              | Endpoints                                                                                                                                 |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Places `/places`   | `GET /venues?city=&minCapacity=` (dates ignored), `GET /venues/{id}`, `POST /bookings`, `DELETE /bookings/{id}`, `GET /bookings?eventId=` |
| Tickets `/tickets` | `GET /ticketing/events/{eventId}/sales` (`taken` is 0 by default), `PUT /__mock/tickets-taken/{eventId}` with `{ "taken": 10 }`           |
| Users `/users`     | `GET /.well-known/jwks.json`, `POST /token` with `{ "sub"?: uuid, "roles": ["promoter"] }` (see below)                                    |
| Reviews `/reviews` | `GET /api/v1/ratings/events/{eventId}` (always 4.2 from 2 reviews), `GET /api/v1/reviews?eventId=&target=EVENT` (the 2 reviews)           |

The shapes are those of the other groups' published APIs: Places venues are full `Venue` objects (the unrated one has no
`rating`), bookings carry `id` and `amount` (days x `pricePerDay`), and `POST /bookings` requires `promoterId`. The
Tickets shape is provisional (Group 3 has no OpenAPI yet).

Seeded venues:

| Venue id                               | City   | Capacity |
| -------------------------------------- | ------ | -------- |
| `11111111-1111-4111-8111-111111111111` | Porto  | 500      |
| `22222222-2222-4222-8222-222222222222` | Lisbon | 2000     |
| `33333333-3333-4333-8333-333333333333` | Porto  | 50       |

Refusals are `application/problem+json` with type `/problems/<code>`: 409 `event-already-booked`, 409 `days-taken`,
422 `unknown-venue`, 422 `unknown-booking`, 400 `invalid-body` (for example no `promoterId`). `DELETE /bookings/{id}`
answers 204, 404 for an unknown booking and 409 `booking-ended` when the booking's `lastDay` is before today.

## Tokens (stand-in for Group 4's Users)

The event service verifies the JWT of Users, so locally the mocks play the issuer: `GET /users/.well-known/jwks.json`
publishes the public key and `POST /users/token` signs a token with `{ "sub": "<uuid, random by default>", "roles": [...] }`
(each role one of `client`, `promoter`, `venue-manager`, `admin`). The answer has the shape of Users' login:
`{ "access_token", "token_type": "Bearer", "expires_in": 3600 }`.

```bash
curl -X POST localhost:4000/users/token -H 'content-type: application/json' -d '{"roles":["client","promoter"]}'
```

The issuer (`iss`) is `MOCK_JWT_ISSUER`, default `http://mocks:4000/users`: set the event service's `JWT_ISSUER` to the same
value (Compose does). The key pair is generated when the process starts, so tokens stop verifying after a restart of the
container. Anyone can ask for any role: this exists for local runs and demos only.

## Cancel a booking (end-to-end demo)

Dev-only: `POST /places/__mock/bookings/{bookingId}/cancel` with an optional `{ "promoterId": "...", "reason": "..." }` (the booking's own `promoterId` by default)
removes the booking and publishes a real `BookingCancelled` message on the `places` exchange (routing key
`BookingCancelled`), so the event service's consumer cancels the event. It needs `MOCK_BROKER_URL` (for example
`amqp://g5-places:local-g5-places-password@broker:5672`); without it the endpoint answers 503 `broker-not-configured` and keeps the booking.
Answers 202 with the published message, 404 for an unknown booking.

With `docker compose up` (`MOCK_BROKER_URL` is already set for `mocks`, `BROKER_URL` for the worker), cancel an event through its
booking and watch it happen:

```bash
# 1. Book a venue for an event through the event service (see its README), or directly in the mock:
curl -X POST localhost:4000/places/bookings -H 'content-type: application/json'   -d '{"eventId":"<eventId>","promoterId":"<promoterId>","venueId":"11111111-1111-4111-8111-111111111111","firstDay":"2027-01-10","lastDay":"2027-01-10"}'
# -> {"id":"<bookingId>", ...}

# 2. Group 5 cancels that booking:
curl -X POST localhost:4000/places/__mock/bookings/<bookingId>/cancel   -H 'content-type: application/json' -d '{"reason":"venue closed"}'

# 3. The worker consumes BookingCancelled, cancels the event, and the relay publishes EventCancelled on the
#    `events` exchange. Check the worker log and the RabbitMQ UI (http://localhost:15672, dcn_admin / local-dev-password):
docker compose logs event-worker
```

Send the same cancel twice (re-create the booking first) and the event still changes once: the consumer is
idempotent.

## Fault injection (circuit-breaker demo)

`PUT /__mock/faults/{places|tickets|reviews}` with `{ "mode": "ok" | "fail" | "slow", "delayMs": 5000 }`.
`fail` answers every request of that group with 503; `slow` waits `delayMs` (default 5000) and then answers.
`GET /__mock/faults` shows the current modes.

Open the event service's Places breaker, then close it again:

```bash
curl -X PUT localhost:4000/__mock/faults/places -H 'content-type: application/json' -d '{"mode":"fail"}'
# call a Places-backed event-service endpoint a few times until it answers 503 without reaching the mock
curl -X PUT localhost:4000/__mock/faults/places -H 'content-type: application/json' -d '{"mode":"ok"}'
```

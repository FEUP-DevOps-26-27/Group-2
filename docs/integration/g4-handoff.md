# Group 2 (Promoters & Events): information for Group 4

This answers the four items in Group 4's guide "Integrating your service with Group 4" (2026-12-11).
The fields we cannot fill yet carry the id of their blocker; see [blockers.md](blockers.md).

## 1. Base URL

`TBD (B1)`: we send it as soon as we are deployed (#37). One base URL serves all our routes: `/events`,
`/events/*`, `/me/*` and `/promoters/*`.

For local tests, use our `edge` proxy:
- with your compose and ours both on one machine: `G2_URL=http://host.docker.internal:8000`;
- in one combined compose: `G2_URL=http://g2-edge:8000` (see [cross-group-compose.md](cross-group-compose.md)).

## 2. Endpoints

**Tokens and roles.** We check your token ourselves (RS256, `aud=dcn-event-platform`, `iss` = your
Gateway, keys from `/.well-known/jwks.json`). The roles come from the `roles` claim:
- **Promoter** means the token has the `promoter` role, which you agreed to add on 2026-12-12 (B2).
- **Owner** means a promoter who owns the event (`sub` = the event's `promoterId`).
- **Any user** means any valid token.

**Errors** are `application/problem+json`:
- **401:** no token, or an invalid one;
- **403:** wrong role (`forbidden-role`), or not the owner;
- **503:** a dependency is down (your keys, Places, ...).

**Shapes.** The exact requests and responses are in the attached `event-service.yaml` (OpenAPI 3).
Every route below is implemented (B11, done 2026-12-13); the `/promoters` routes are in `promoter-service.yaml`.

| Method and path | What it does | Access | Status |
|---|---|---|---|
| `POST /promoters` | Register as a promoter (profile) | Any user | **available** |
| `PUT /promoters/me` | Update my promoter profile | Promoter | **available** |
| `GET /promoters/{promoterId}` | Promoter profile (contact email only) | Any user | **available** |
| `POST /events` | Create an event (DRAFT) | Promoter | **available** |
| `PUT /events/{eventId}` | Update an event | Owner | **available** |
| `DELETE /events/{eventId}` | Delete a DRAFT event | Owner | **available** |
| `GET /events/{eventId}/places` | Places available for the event's dates and size | Owner, event in DRAFT | **available** |
| `PUT /events/{eventId}/place` | Book a place for the event | Owner | **available** |
| `POST /events/{eventId}/publish` | Publish the event | Owner | **available** |
| `POST /events/{eventId}/postpone` | Postpone the event | Owner | **available** |
| `POST /events/{eventId}/cancel` | Cancel the event | Owner | **available** |
| `GET /events/{eventId}` | Event details | **Public**, except DRAFT (owner only). Please make it public at the Gateway (B7) | **available** |
| `GET /events?category=&city=&from=&to=&page=&limit=` | Search published events | Public | **available** |
| `GET /me/events?status=` | My events | Promoter | **available** |
| `GET /events/{eventId}/rating?includeReviews=` | Event rating (from Group 1) | Any user | **available** |

Routes for other services only, not for the frontend and not through the Gateway:
- `GET /promoters/{promoterId}/tax-id` (Group 3);
- `GET /events/review-eligibility` (Group 1): **available**.

## 3. Events we publish

- **Exchange:** `events` (topic). The routing key is the event type.
- **Messages:** persistent, `content-type: application/json`, with publisher confirms. The AMQP
  `messageId` equals the body's `messageId`.
- **Envelope.** We keep the envelope already agreed with Groups 1, 3 and 5, not the one suggested in
  your guide:
  - `messageId` (UUID): de-duplicate on it;
  - `type`: same as the routing key;
  - `occurredAt` (ISO 8601 UTC);
  - `schemaVersion` (integer);
  - `payload` (object).
- **Consumption:** we consume `BookingCancelled` from `places` (Group 5), on queue
  `g2.event-service.booking-cancelled`, which dead-letters through `g2.dlx`.

```json
{ "messageId": "6f1c2a4e-8d0b-4c3e-9a51-2b7e0d4f9c10", "type": "EventPublished", "occurredAt": "2026-12-16T10:00:00.000Z", "schemaVersion": 1,
  "payload": { "eventId": "a3b0c9e2-1d4f-4e6a-8b7c-5d2e1f0a9b8c", "promoterId": "3b241101-e2bb-4255-8caf-4136c566a962", "title": "Porto Jazz Night", "category": "MUSIC", "minAge": 16, "maxTickets": 500, "placeId": "11111111-1111-4111-8111-111111111111", "reservationId": "b7e2d1c0-4a3f-4e5d-9c8b-7a6f5e4d3c2b", "startDateTime": "2027-01-20T21:00:00.000Z", "endDateTime": "2027-01-20T23:30:00.000Z" } }
```
```json
{ "messageId": "…", "type": "EventPostponed", "occurredAt": "…", "schemaVersion": 1,
  "payload": { "eventId": "…", "reservationId": "…", "previousStartDateTime": "2027-01-20T21:00:00.000Z", "previousEndDateTime": "2027-01-20T23:30:00.000Z", "newStartDateTime": "2027-02-03T21:00:00.000Z", "newEndDateTime": "2027-02-03T23:30:00.000Z" } }
```
```json
{ "messageId": "…", "type": "EventPlaceChanged", "occurredAt": "…", "schemaVersion": 1,
  "payload": { "eventId": "…", "previousPlaceId": "11111111-1111-4111-8111-111111111111", "newPlaceId": "22222222-2222-4222-8222-222222222222", "newReservationId": "…", "placeName": "Lisbon Arena", "city": "Lisbon", "maxTickets": 2000 } }
```
```json
{ "messageId": "…", "type": "EventUpdated", "occurredAt": "…", "schemaVersion": 1,
  "payload": { "eventId": "…", "title": "Porto Jazz Night (new line-up)", "maxTickets": 450 } }
```
```json
{ "messageId": "…", "type": "EventCancelled", "occurredAt": "…", "schemaVersion": 1,
  "payload": { "eventId": "…", "reason": "Artist unavailable", "reservationId": "…" } }
```
```json
{ "messageId": "…", "type": "EventCompleted", "occurredAt": "…", "schemaVersion": 1,
  "payload": { "eventId": "…", "placeId": "11111111-1111-4111-8111-111111111111", "completedAt": "2027-01-20T23:30:00.000Z" } }
```

`EventUpdated` (agreed with Group 3) is published when a PUBLISHED event changes its title or `maxTickets` without a change of place. It always carries both current values, not only the field that changed.

## 4. Demo accounts (B9)

| Email | Role needed |
|---|---|
| `TBD` | `promoter` (B2) |
| `TBD` | `promoter` (a second promoter, to show owner checks) |

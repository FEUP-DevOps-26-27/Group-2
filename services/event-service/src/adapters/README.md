# adapters

Implement the ports from `application/` and talk to the outside world. To add a new integration, add a new
subfolder here and wire it in `main/`. Suggested subfolders (create them when you need them):

- `http/`: Express app (platform code already here), feature routers registered through
  `createApp({ routes })` (bound route definitions), auth middleware (the verified JWT of Users, `X-Service-Name` on the internal listener from
  services), and error mapping to problem+json (see the table in design doc section 7).
- `db/`: Prisma repositories. Tables owned by this service: `event`, `outbox` (transactional outbox) and
  `processed_message` (idempotent consumer). Schema and migrations live in `prisma/`.
- `clients/`: outbound HTTP clients for Places (Group 5), Tickets (Group 3), Reviews (Group 1) and the Promoter
  service. Use `fetch` with timeouts (`HTTP_TIMEOUT_MS`) and a circuit breaker; send `X-Service-Name: events`
  and `X-Request-Id`.
- `messaging/`: broker publisher and consumer behind a port. RabbitMQ vs Pulsar is pending Group 4 (Q1).
  Message shapes come from `@group2/contracts`.

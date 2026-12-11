# Architecture decision records

Decisions worth recording: a real choice between alternatives, with lasting consequences. New ones copy
[`0000-template.md`](0000-template.md) and take the next number.

| #    | Decision                                                                                         | Status   | Date       |
| ---- | ------------------------------------------------------------------------------------------------ | -------- | ---------- |
| 0001 | [One repository, two services, a shared contracts package](0001-monorepo-with-shared-contracts.md) | Accepted | 2026-11-28 |
| 0002 | [Rich DDD aggregates inside hexagonal layers](0002-rich-ddd-aggregates-hexagonal.md)               | Accepted | 2026-12-01 |
| 0003 | [API and worker as two processes, exactly one worker](0003-api-and-single-worker-processes.md)     | Accepted | 2026-11-28 |
| 0004 | [Security model: trust the Gateway's identity headers](0004-trust-gateway-identity-headers.md)     | Superseded by 0010 | 2026-12-05 |
| 0005 | [Transactional outbox, written through a unit of work](0005-transactional-outbox-with-unit-of-work.md) | Accepted | 2026-12-05 |
| 0006 | [Optimistic concurrency with a version column](0006-optimistic-concurrency-with-version.md)        | Accepted | 2026-11-28 |
| 0007 | [Timeout and circuit breaker on outbound calls](0007-timeout-and-circuit-breaker-on-outbound-calls.md) | Accepted | 2026-12-05 |
| 0008 | [Idempotent consumer and dead-letter queue](0008-idempotent-consumer-and-dead-letter-queue.md) | Accepted | 2026-12-05 |
| 0009 | [Observability: prom-client + Prometheus, OpenTelemetry traces to Tempo, logs to Loki, one Grafana](0009-observability-stack.md) | Accepted | 2026-12-06 |
| 0010 | [Verify the Users JWT in each service; roles from the token; service calls on an internal listener](0010-verify-jwt-in-service-internal-listener.md) | Accepted | 2026-12-11 |

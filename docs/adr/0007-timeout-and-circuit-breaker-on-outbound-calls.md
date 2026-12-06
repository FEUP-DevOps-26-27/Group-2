# 0007. Timeout and circuit breaker on outbound calls

- **Status:** Accepted
- **Date:** 2026-12-05

## Context

The Event service calls Promoter Service, Places (Group 5), Tickets (Group 3) and Reviews (Group 1) while a user
waits. Spec §4.3 ("Failures") says a dependency that does not answer must not hang the request or take the
service down: the caller gets a 503, and Group 5's business refusals (409, 422) keep their own status. A
dependency that accepts the connection and never answers would otherwise hold a request until the OS gives up.

## Decision

Every dependency has its own `ResilientHttpClient`: a per-call `AbortSignal.timeout` inside an `opossum`
circuit breaker. A timeout, network error, 5xx, malformed 2xx body or open breaker becomes
`DependencyUnavailableError`, returned as 503 `urn:group2:problem:dependency-unavailable`. 4xx answers are
business answers: they are returned to the client, never count as failures and never open the breaker. The
timeout and the breaker settings are named constants in `src/adapters/clients/` (one per client), not env vars.
Readiness checks only the database: a downstream that is down must not take our API out of rotation.

## Alternatives considered

- **No breaker, timeouts only** — every request still waits the full timeout while the dependency is down, and
  the pending calls pile up.
- **Retries with backoff on synchronous calls** — multiplies the latency of a user request, and can double-book
  on `POST /bookings`, which is not idempotent.
- **A service mesh** — does the same outside the code, but is out of scope for a Compose deployment.

## Consequences

- Positive: a dead dependency costs one timeout, then fails fast with a clear 503; the breaker closes by itself
  after a probe succeeds; the mocks' fault injection demonstrates it.
- Negative: the constants are per client and need a code change to tune; a dependency with few calls may never
  reach the breaker's volume threshold, so each of those calls still waits the timeout.
- Follow-up: breaker state will be exported as metrics in phase 4.

## References

Spec §4.3; infrastructure design (2026-12-05) §4.3; `src/adapters/clients/http-client.ts`; `mocks/README.md`.

# 0004. Security model: trust the Gateway's identity headers, enforce caller rules per route

- **Status:** Superseded by [0010](0010-verify-jwt-in-service-internal-listener.md) (2026-12-11): the Gateway forwards to our public URL, so the headers can be forged.
- **Date:** 2026-12-05

## Context

Group 4's Gateway authenticates users and forwards the user id as `X-User-Id` (spec §4.4). Services identify
themselves with `X-Service-Name` (we send `events` to Group 5). The spec fixes who may call what (§4.1): owner-only
operations, `getReviewEligibility` for the Group 1 service only, `getTaxId` for the owner or the Group 3 service.
The code will not be deployed, but must be ready to be.

## Decision

We authenticate nothing ourselves and trust the two headers. `adapters/http/auth.ts` reads them on every request
(blank counts as missing) and each route declares its caller rule: `requireUser` (401 if no user),
`requireService(...)` (401 if no service, 403 if not allowed), `requireCaller`, or none for public routes.
Ownership is checked by the aggregate (`event.assertOwnedBy`, 403). Allowed service names are constants.

Already in place and part of the model: containers run as a non-root user; 500 responses never include error
details in production; `express.json()` limits the body size.

## Alternatives considered

- **`helmet`** — its headers protect pages in a browser; little value for a JSON API behind a Gateway.
- **Rate limiting in each service** — the Gateway's job.
- **A shared secret between services, checked on service routes** — not needed while the Gateway is the only way
  in; kept as a later improvement if Group 4 says services reach us directly, or that the Gateway does not strip
  an `X-Service-Name` sent by a client (otherwise anyone could read a tax ID).

## Consequences

- Positive: small, testable, matches the spec's division of responsibilities.
- Negative: security depends on the network: anyone who can reach the service directly can impersonate a user or
  a service. To revisit with Group 4 (Q6).

## References

Spec §4.1, §4.4; infrastructure design (2026-12-05) §9; `src/adapters/http/auth.ts`.

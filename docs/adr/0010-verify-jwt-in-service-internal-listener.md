# 0010. Verify the Users JWT in each service; roles from the token; service calls on an internal listener

- **Status:** Accepted (supersedes [0004](0004-trust-gateway-identity-headers.md))
- **Date:** 2026-12-11

## Context

ADR 0004 trusted the Gateway's `X-User-Id` header, on the assumption that the Gateway would be the only way in.
That assumption no longer holds. Group 4's Gateway is an AWS API Gateway (HTTP API) that forwards our routes to a
**public base URL** (`g2Url`, `HttpUrlIntegration`, no VPC link), so anyone who finds that URL can call us
directly and set any header.

What Group 4 gives us:

- The Users service signs **RS256** JWTs. Each token carries `iss` (the Gateway URL), `aud` `dcn-event-platform`,
  `sub` (the user id) and `roles`, a comma-separated string.
- The roles are `client`, `promoter`, `venue-manager` and `admin`. A new user is a `client`, and an `admin`
  grants the other roles.
- The public keys are at `${issuer}/.well-known/jwks.json`.
- The Gateway checks the token, overwrites `X-User-Id` and `X-User-Roles`, strips `X-Service-Name`, and forwards
  `Authorization` unchanged.

Other services call us directly, without the Gateway. Group 3 (Tickets) sends only `X-Service-Name: tickets`
(`GET /events/{eventId}`, `GET /promoters/{promoterId}/tax-id`). Group 1 (Reviews) will call
`getReviewEligibility` with `X-Service-Name: reviews`. Group 5 (Places) faced the same problem and decided it in
their ADR-0011: they verify the JWT in the service, and they accept `X-Service-Name` only on an **internal
listener** that is never published. We already call that internal listener with `X-Service-Name: events`.

The course asks for the roles and the operations each role may call, for a live 401 → 403 → 2xx, and for one
alternative considered.

## Decision

1. **Verify the token in the service** (`packages/auth`, built on `jose`). We check the RS256 signature against
   Group 4's JWKS, which is cached and refetched when a token carries an unknown `kid`. We also check `iss`
   (`JWT_ISSUER`), `aud` `dcn-event-platform` and `exp`. The user id comes from `sub` and the roles from `roles`.
   We **never** trust `X-User-Id` or `X-User-Roles`. If `X-User-Id` differs from `sub`, we only log it.
   - A missing token on a protected route gives 401 `unauthenticated`.
   - A token that fails any check gives 401 `invalid-token`. Both 401s carry `WWW-Authenticate: Bearer`.
   - Keys that cannot be fetched (Users down) give 503 `token-keys-unavailable`: our dependency failed, not
     the client's token.
2. **Roles from the verified token.** Each route declares its rule in `defineRoute` (`auth`): `public`, `user`
   (any valid token), `{ roles: [...] }`, `caller`, or `{ services: [...] }`. A valid token without a required
   role gives 403 `forbidden-role`. Ownership is still checked by the aggregate (403 `not-event-owner`).
3. **Two listeners per service:**
   - The **public** listener (port 3002) accepts only Bearer JWTs and ignores `X-Service-Name`. Service-only
     routes are not mounted on it, so they answer 404 there.
   - The **internal** listener (port 3003) is reachable only on the private Docker network and is never
     published. It serves every route and also accepts `X-Service-Name` from the allowed services.

   This is Group 5's model, so the subsystem has one rule, and no other group has to change its client.

### Roles per operation

| Operation (event service)                                   | Rule                                   |
| ----------------------------------------------------------- | -------------------------------------- |
| `findEvents`                                                | public                                 |
| `getEventDetails`                                           | public; a DRAFT only for its owner     |
| `getEventRating`                                            | any authenticated user                 |
| `createEvent`, `listMyEvents`                               | role `promoter`                        |
| `requestPlaces`, `bookPlace`, `updateEvent`, `deleteEvent`, | role `promoter`, and the caller owns   |
| `publishEvent`, `postponeEvent`, `cancelEvent`              | the event (aggregate)                  |
| `getReviewEligibility`                                      | service `reviews`, internal listener   |

| Operation (promoter service) | Rule                                                         |
| ---------------------------- | ------------------------------------------------------------ |
| `registerPromoter`           | any authenticated user                                       |
| `updatePromoterProfile`      | role `promoter`                                              |
| `getPromoterProfile`         | any authenticated user; service `events` on internal listener |
| `getTaxId`                   | the owner (role `promoter`), or service `tickets` on the internal listener |

`client`, `venue-manager` and `admin` grant nothing extra here. `admin` is a role of Group 4's Users service.

## Alternatives considered

- **Keep ADR 0004 and trust the Gateway's headers.** Rejected. The service is public, so anyone could forge
  `X-User-Id` and act as any promoter.
- **A shared secret (`X-Service-Key`) on service routes.** This works across networks, which is its advantage.
  Rejected because Groups 1 and 3 send only `X-Service-Name`: they would have to change their clients and agree
  on secrets with us a few days before delivery, and Group 5 already chose the other model.
- **mTLS between services.** Rejected: certificates for every group and every environment, too heavy for the
  scope.
- **An IP allowlist of the Gateway.** Rejected: API Gateway egress IPs are AWS-wide and change, and an allowlist
  says nothing about which user is calling.

## Consequences

- Positive:
  - A direct call to the public URL without a valid token gets 401, and a forged header gets nothing.
  - The 401 → 403 → 2xx demo follows from the route rules.
  - The verification code is shared with the promoter service (`@group2/auth`).
- Positive: tests sign real RS256 tokens with a local key pair (`@group2/auth/testing`). Verification is never
  turned off. Locally, the mocks act as Group 4's Users: `POST /users/token` and the JWKS. Pointing `JWT_ISSUER`
  at Group 4 is the only change for real tokens.
- Negative: service calls work only where the services share a network, that is in the integrated compose. If
  the groups are deployed separately, Group 3's and Group 1's direct calls cannot reach our internal listener. A
  shared key would then be needed, the alternative above. This is the same limit Group 5 accepted.
- Negative: a revoked role stays valid until the token expires (at most 1 h, Group 4's setting).
- Negative: a promoter needs both the `promoter` role from Group 4 and a promoter profile with us
  (`createEvent` still checks the profile).

## References

Issues #42 and #33. Group 4: `dcn_architecture/lib/dcn-stack.ts`, `users-service/src/app.js`. Group 5:
`docs/adr/0011-jwt-validation-and-venue-manager-role.md`. Code: `packages/auth`,
`services/event-service/src/adapters/http/auth.ts`, `route.ts`, `app.ts`, `src/main/api.ts`.

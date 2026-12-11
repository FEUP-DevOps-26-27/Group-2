# @group2/auth

Verification of the JWTs issued by Group 4's Users service. Framework-agnostic: no Express here.

## Contract with Group 4

- RS256, `iss` = their API Gateway URL, `aud` = `dcn-event-platform`, `sub` = user id, `exp` required.
- `roles` is a comma-separated string (`"client,promoter"`); an array of strings is tolerated.
  Roles: `client`, `promoter`, `venue-manager`, `admin`.
- Public keys at `${issuer}/.well-known/jwks.json` (cached by `jose`, refetched on an unknown `kid`).

## Use

```ts
const verifier = createJwtVerifier({ issuer: config.JWT_ISSUER });
const { userId, roles } = await verifier.verify(bearerToken(req.get('Authorization'))!);
```

Any failure throws `InvalidTokenError` with a short `reason` (`expired`, `bad-signature`,
`wrong-audience`, ...). The token itself is never part of the error.

## `@group2/auth/testing`

`createTestIssuer({ issuer })` generates a throwaway key pair and signs tokens. Used by tests and by
`mocks/` (the local stand-in for Users). Never use it for real authentication.

Build before depending on it: `npm run build -w @group2/auth`.

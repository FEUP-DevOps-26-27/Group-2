# Integration blockers

Everything our integration waits on, in one place. Each row says who unblocks it, what it blocks, and the
exact place to change once it is resolved. The same id appears as a `Blocker Bn` comment at that place in
the code, so `grep -rn "B6" deploy docs` finds every spot. When a blocker is resolved, apply the change,
set its status to **Done (date, PR)**, and keep the row for the report.

| Id | Blocked | Who unblocks | Apply when resolved | Status |
|---|---|---|---|---|
| B1 | Our public base URL: the `g2Url` in Group 4's `cdk.json`, the "Base URL" in [g4-handoff.md](g4-handoff.md) | us (#37, deployment) | Fill the URL in `g4-handoff.md` and send it to Group 4 | Open |
| B2 | Accounts with the `promoter` role. Group 4 agreed on 2026-12-12 to add it, but their `grantRole` only knows `venue-manager` and `admin` today | Group 4 | Locally: set `{client,promoter}` in Adminer ([group4-local.md](group4-local.md)). When `grantRole` takes `promoter`, use it in the walkthrough and in `deploy/integration/smoke.sh` (add a promoter call that expects 200) | Open |
| B3 | `/promoters` routes through Group 4's local Gateway: the promoter service fetches keys from the issuer URL, which is not reachable inside Docker | Daniel | The promoter service passes `jwksUrl: config.JWT_JWKS_URL` to `createJwtVerifier`. The compose files already set `JWT_JWKS_URL` | Open |
| B4 | promoter-api crashes with `NODE_ENV=development`: its logger needs `pino-pretty`, a devDependency missing from the image | Daniel | Use pretty output only when `process.stdout.isTTY` (as `services/event-service/src/shared/logger.ts` does). Until then `deploy/compose.g2.yaml` runs it with `production` | Open |
| B5 | Promoter database schema in the composes: there is no promoter migrate service yet | Daniel (his migrations) | Add `g2-promoter-migrate` to `deploy/compose.g2.yaml` (and `promoter-migrate` to `docker-compose.yml`), like the event ones, and make the API depend on it | Open |
| B6 | Real Groups 1, 3 and 5 in the integrated compose: they publish no images and no includable compose yet, so `g2-mocks` stands in | Groups 1, 3, 5 | Replace `deploy/integration/blocks/g1.yaml`, `g3.yaml` or `g5.yaml` with an `include:` of their pinned repo. Set the matching `G2_*_API_URL` in `blocks/g2.env`. Drop `COMPOSE_PROFILES=mocks` in `deploy/integration/.env` once no mock is needed | Open |
| B7 | All-groups compose and spec alignment. We ask Group 4 for: `GET /events/{id}` public (our spec; their Gateway only makes `GET /events` public, Q15); configurable host ports; `g4-`-prefixed service and volume names; published images | Group 4 | Update the G4 SHA in `deploy/integration/blocks/g4.yaml`; adjust the smoke if routes change | Asked (see [cross-group-compose.md](cross-group-compose.md)) |
| B8 | Other groups pulling our images without logging in: packages from this private repo are private | a repo admin, in GitHub → Packages → each package → Package settings → Change visibility | Nothing in code. Until then: `docker login ghcr.io` with a token that has `read:packages`, or `docker compose up --build` | Open |
| B9 | Demo accounts for Group 4 (email and role) | the user | Register at Group 4 (`POST /users/register`, max 5 per hour per network), then fill the table in `g4-handoff.md` and send it | Open |
| B10 | Production broker: address and our `g2-events` password (sent privately by Group 4) | Group 4 | Set `BROKER_URL=amqps://g2-events:<secret>@<address>:5671` as a secret where we deploy (#37). Never commit it | Open |
| B11 | Endpoints not implemented yet: #6, #7, #8, #11, #12, #13, #14, #15, #16, #27, #28 (and the promoter routes, #2 to #5) | us | Each one adds its route to the OpenAPI file. Mark it "available" in `g4-handoff.md` and tell Group 4 | Open |

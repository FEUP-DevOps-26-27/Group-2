# G2 compose for other groups, integrated compose, and Group 4 handoff

- **Date:** 2026-12-12. **Issue:** #48 (parts 2 and 3). **Branch:** `feat/g2-compose-and-integration`.
- **Status:** approved in conversation on 2026-12-12. The user asked for it to be "ready to be extended later with blocks and blockers in case of changes".
- **Follows:** `2026-12-12-group4-integration-design.md` (part 1, merged in #49).

## Intent

1. Other groups can run our subsystem next to theirs from a compose file. This is part 2.
2. Our integrated system (rubric G3: "your subsystem and the ones it depends on, from one shared configuration") starts with one command. It is built from **blocks**, one per group, so swapping a mock for a group's real service is a one-line change. This is part 3.
3. Everything that waits on someone else is a numbered **blocker**, listed in one register. The register says who unblocks it, what it blocks, and which file or line changes when it is resolved. That place in the code carries a `# Blocker Bn` comment.
4. Group 4 gets the information file their guide asks for. The fields we cannot fill yet are marked with their blocker number.

Non-goals:
- deploying to a public URL (#37);
- new endpoints;
- changing Daniel's code;
- changing our own `docker-compose.yml`, which stays the I5 dev setup.

## Findings that shape it

- Compose 2.39 can `include` a Git URL pinned to a commit. Tested with G4's repo at `be9aaf0`: all their services load.
- G4's service names are `db`, `users`, `users-direct`, `gateway`, `adminer`, `broker`, `prometheus` and `grafana`. Their volumes are `db-data`, `users-keys` and `broker-data`. They publish ports on `127.0.0.1` only.
- With every service of ours prefixed `g2-`, the integrated compose works now, without changes on G4's side.
- G4's gateway reads `G2_URL`. Its tokens have `iss` `http://localhost:8080`, and the JWKS is reachable inside the network at `http://gateway:8080/.well-known/jwks.json`. The broker is `broker:5672`, with user `g2-events`.
- Our repo is private, so GHCR packages are private unless a repo admin makes them public in the GitHub UI (B8).

## Design

### Part 2: the G2 block (`deploy/compose.g2.yaml`)

- **Services:** `g2-edge`, `g2-event-api`, `g2-event-worker`, `g2-event-migrate`, `g2-event-db`, `g2-promoter-api`, `g2-promoter-db`, plus `g2-mocks` under the profile `mocks`.
- **Volumes:** `g2-event-db-data` and `g2-promoter-db-data`.
- **Images:** each service has both `image: ghcr.io/feup-devops-26-27/group-2/<name>:${G2_TAG:-main}` and a `build:` section. Pulling works once the images are published; `--build` works from the source, including from a remote include.
- **Ports:** only `g2-edge` is published, on `127.0.0.1:${G2_EDGE_PORT:-8000}`.
- **Defaults** assume G4's local platform in the same project:
  - `BROKER_URL=amqp://g2-events:local-g2-events-password@broker:5672`;
  - `JWT_ISSUER=http://localhost:8080`;
  - `JWT_JWKS_URL=http://gateway:8080/.well-known/jwks.json`;
  - the other groups' URLs point at `g2-mocks`.
  - Every default can be overridden with the same variable name as in `.env.example`.
- `g2-promoter-api` runs with `NODE_ENV=production`, which avoids B4.
- **Edge config:** `deploy/edge/nginx.conf` becomes an nginx template (`deploy/edge/default.conf.template`) with `${EVENT_UPSTREAM}` and `${PROMOTER_UPSTREAM}`. Our root compose and the G2 block both mount the template, with different upstream names. The behaviour is unchanged.
- **CI publishes on push to `main`:**
  - images `event-service` (runtime target), `event-service-migrate` (migrate target), `promoter-service` and `mocks`;
  - tags `main` and `sha-<short>`;
  - an OCI `source` label, so the packages link to the repo.

### Part 3: the integrated compose (`deploy/integration/`)

- `compose.yaml` only lists blocks:
  - `blocks/g4.yaml` includes G4's repo at a pinned SHA, with `G2_URL=http://g2-edge:8000` from `blocks/g4.env`;
  - `blocks/g2.yaml` includes `../compose.g2.yaml` with the `mocks` profile on;
  - `blocks/g1.yaml`, `blocks/g3.yaml` and `blocks/g5.yaml` are empty placeholders whose comments say what to put there once each group publishes something includable (B6).
- **Changing a group's version or source is one line in its block.**
- **`smoke.sh`, from the host:**
  - G4's gateway answers 401 without a token on a G2 route;
  - a user registered and logged in at G4 calls `GET /events/<id>/places` through the gateway and gets **our** 403 `forbidden-role` as `application/problem+json`, which proves routing plus token checking with G4's keys;
  - on G4's broker, `g2.event-service.booking-cancelled` exists and has one consumer.
- **CI:** `.github/workflows/integration.yml` runs `up --build --wait`, then the smoke, then `down -v`. It runs on push to `main`, on manual dispatch, and on PRs that touch `deploy/**`.

### Blockers register (`docs/integration/blockers.md`)

Each blocker is a table row with: id, what is blocked, who unblocks it, how to apply the change (exact file), and status. The initial set:

| Id | Blocked | Owner |
|---|---|---|
| B1 | Public base URL for the handoff and for G4's `g2Url` | us (#37) |
| B2 | `promoter` role in G4's `grantRole` (until then, set roles in Adminer) | G4 |
| B3 | `/promoters` through G4's gateway (the `jwksUrl` line) | Daniel |
| B4 | promoter-api crash with `NODE_ENV=development` | Daniel |
| B5 | Promoter DB migrations in the compose (`promoter-migrate`) | Daniel |
| B6 | Real G1, G3 and G5 blocks instead of mocks | G1, G3, G5 |
| B7 | G4 changes: `GET /events/{id}` public (Q15), configurable ports, images, `g4-` prefixes | G4 |
| B8 | GHCR packages public | repo admin (UI) |
| B9 | Demo account emails | the user |
| B10 | Production broker address and password | G4 (private) |
| B11 | Endpoints not implemented yet (#6–#8, #11–#16, #27, #28) | us |

### Documents for the other groups

- `docs/integration/cross-group-compose.md`: the proposed rules, an example umbrella file, how to include our block, and the requests to G4 (B7).
- `docs/integration/g4-handoff.md`: the file G4 asked for.
  - The base URL (B1).
  - The endpoints, with method, path, access and status. The request and response shapes are in the attached `openapi/event-service.yaml`; planned routes are added there as they land (B11).
  - The events on exchange `events`: our envelope, the 5 types with one sample each, and `EventUpdated`, which is agreed with G3 and comes with #7.
  - The demo accounts (B9).
- README: a section "Run Group 2 on your machine (other groups)".

## Tasks (done inline, in this order)

1. Turn the edge config into a template, and keep the root compose working. Verify by re-running `deploy/edge/smoke.sh`.
2. Write `deploy/compose.g2.yaml`. Check it with `docker compose -f deploy/compose.g2.yaml --profile mocks config`.
3. Write `deploy/integration/` (blocks, env and smoke). Verify with `up --build --wait` and the smoke, locally.
4. Add the CI publish job and `integration.yml`.
5. Write the blockers register, the cross-group doc, the G4 handoff and the README.
6. Run the full checks, open a PR, merge when green, and give the user two WhatsApp messages: one for G4, one for all groups.

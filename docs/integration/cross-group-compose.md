# Proposal: one compose for all groups

Rubric item G3 asks each group to start "the integrated system (your subsystem and the ones it depends on)
from one shared configuration". Docker Compose can `include` a compose file straight from a Git repository,
pinned to a commit. So every group can publish one **block** (a compose file with its services), and any
group can build its integrated system by listing the blocks it needs. This page proposes the few rules that
make blocks combine without clashes. Group 2 already follows them (`deploy/compose.g2.yaml`) and uses
Group 4's platform this way (`deploy/integration/`).

## The rules

1. **Prefix every service and volume name with your group** (`g1-`, `g2-`, `g3-ticketing-`, `g3-billing-`,
   `g4-`, `g5-`). Compose refuses two blocks that define the same name, and `db`, `api` and `broker`
   would otherwise collide.
2. **Publish no host ports except the Gateway** (Group 4: `127.0.0.1:8080`). Containers reach each other
   by service name on the shared network. If you need a port for debugging, make it a variable:
   `'127.0.0.1:${G5_PORT:-4005}:4005'`.
3. **One broker and one token issuer: Group 4's.** Read the broker URL and the token issuer from
   environment variables, with the local-platform values as defaults:
   - `amqp://<your user>:local-<your user>-password@broker:5672`
   - issuer `http://localhost:8080`, keys at `http://gateway:8080/.well-known/jwks.json` (inside the
     network the issuer host is not reachable, so take the key URL from its own variable).
4. **Point at other groups through variables**, defaulting to their block's service name, e.g.
   `PLACES_API_URL=${PLACES_API_URL:-http://g5-api:4005}`.
5. **Publish images** (GHCR is free for the organization), and keep a `build:` section next to `image:`,
   so `docker compose up --build` still works from the source.
6. **Tell everyone your block's path and the commit to pin** when it changes.

## The combined file

```yaml
# compose.yaml: the whole platform
name: dcn
include:
  - path: https://github.com/FEUP-DevOps-26-27/group4.git#<commit>:compose.yaml
    env_file: g4.env # G1_URL=http://g1-api:4001, G2_URL=http://g2-edge:8000, ...
  - https://github.com/FEUP-DevOps-26-27/Group-2.git#<commit>:deploy/compose.g2.yaml
  - https://github.com/FEUP-DevOps-26-27/feup.devops.places.git#<commit>:<path to G5 block>
  - ... # Group 1, Group 3
```

`docker compose up -d --wait` then starts everything. Updating a group means changing its commit. Group 4's
repo is the natural home for this file, because every group depends on it. Each group can also keep a
smaller version with only what it depends on (that is what rubric G3 checks).

## Group 2's block

- File: `deploy/compose.g2.yaml` in `FEUP-DevOps-26-27/Group-2`.
- Services: `g2-edge`, the one base URL on port 8000 (`/events`, `/me`, `/promoters`), plus
  `g2-event-*`, `g2-promoter-*`, and `g2-mocks` (profile `mocks`, our fakes of Groups 1, 3 and 5).
- Images: `ghcr.io/feup-devops-26-27/group-2/{event-service,event-service-migrate,promoter-service,mocks}:main`.
- Variables: `G2_BROKER_URL`, `G2_JWT_ISSUER`, `G2_JWT_JWKS_URL`, `G2_PLACES_API_URL`,
  `G2_TICKETS_API_URL`, `G2_REVIEWS_API_URL`, `G2_EDGE_PORT` and `G2_TAG`. The defaults suit Group 4's
  local platform.
- Group 4's Gateway reaches us with `G2_URL=http://g2-edge:8000`.

## Requests to Group 4 (blocker B7)

1. **Make `GET /events/{eventId}` public, as well as `GET /events`.** Our spec has event details public,
   but only `DRAFT` events are owner-only, and we check that ourselves.
2. **Make your host ports variables** (`9090`, `3001`, `5672`, `15672`, `8081`, `8082`, `55432`). With
   several groups' blocks on one machine they clash: our Grafana uses 3000, other groups' services use
   3001.
3. **Prefix your service and volume names with `g4-`**, or at least rename `db`, `broker` and
   `prometheus`, which other groups are likely to use too.
4. **Publish your images** (gateway and users), so other groups need not build them. Building also fails
   on machines whose antivirus intercepts HTTPS.

# The demo runs on the integrated stack

**Decision (user, 2026-12-14):** the whole demo runs on `deploy/integration/` (Group 4's Gateway, Users and
broker, Group 5's real Places, us). The rubric's scenario and security checks need real tokens and real
services, and the two stacks cannot run side by side (same host ports).

**Constraint (user):** no new parallel files or blocks, and delete what the change leaves unused.

## Changes

1. **Observability moves into one shared file, `observability/compose.yaml`** (moved, not copied, out of the
   root `docker-compose.yml`). Its services are `g2-prometheus`, `g2-tempo`, `g2-loki`, `g2-alloy`,
   `g2-grafana`, so they do not clash with Group 4's `prometheus`, `grafana`, `loki`. The root compose and
   `deploy/integration/blocks/g2.yaml` both `include` it.
   - Configs name `g2-*` hosts. The root compose gives `event-api`, `event-worker` and `promoter-api` the
     network aliases `g2-event-api`, `g2-event-worker`, `g2-promoter-api`, so one `prometheus.yml` works in both.
   - Alloy keeps `(g2-)?(event-api|event-worker|mocks)` and labels them without the prefix: the dashboard and
     the Tempo→Loki query stay as they are.
   - `deploy/compose.g2.yaml` sends traces to `${G2_OTLP_ENDPOINT:-}` (empty: tracing off for other groups);
     `blocks/g2.env` sets it to `http://g2-tempo:4318`.
   - Integration `.env`: `PROMETHEUS_PORT=9091` (Group 4's Prometheus holds 9090).
2. **`scripts/demo.sh` is rewritten for the integrated stack** (no second script). Same subcommands; tokens
   from Group 4's `/users/login`, calls through the Gateway (:8080), resilience by real failures of Group 5's
   Places: `docker compose stop g5-places` (breaker, fallback), `docker compose pause g5-places` (timeout);
   `cancel-booking` by Group 5's venue manager. Removed: `fault` (no mock to set).
3. **`scripts/demo.sh op <operationId>`**: creates what the operation needs, calls it, prints request, status
   and body, then checks the answer against `openapi/*.yaml` (status documented, required fields present,
   no undocumented field).
4. **k6**: `load/traffic.js` takes tokens and the event id from env (demo.sh logs in) and calls the Gateway;
   demo.sh stops and starts Places in the middle third. It runs with `docker run` on the integration
   network, so the root compose's `k6` service is deleted.
5. **Docs**: README "Demo" and `docs/demo.md` describe the integrated stack, in rubric order.
   `e2e-scenario.sh` stays (the scenario; the report points at it).

## Tasks

- [x] 1 observability/compose.yaml + configs + root compose + g2 block, verified on both stacks
- [x] 2 demo.sh rewritten, every subcommand run on the integrated stack
- [x] 3 `op` with the OpenAPI check, run for every operation
- [x] 4 k6 traffic on the integrated stack, dashboard fills
- [x] 5 README and docs/demo.md; delete what is unused

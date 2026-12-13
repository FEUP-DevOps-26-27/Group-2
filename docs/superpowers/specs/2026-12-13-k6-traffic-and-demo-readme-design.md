# k6 demo traffic and the demo commands in the README

- **Date:** 2026-12-13
- **Issue:** #67 (assignee: frutastontas)
- **Branch:** `feat/67-k6-traffic-demo-readme`
- **Status:** approved 2026-12-13

## 1. Intent

Two changes for the demo on 2026-12-16:

1. **k6 replaces the curl loop of `scripts/demo.sh traffic`.** That loop is a bash `while` that sends six `curl`s every 0.5 s. k6 (Grafana Labs, a load-testing tool scripted in JavaScript) gives:
   - a steady, configurable request rate;
   - a scripted fault phase;
   - pass/fail thresholds;
   - an end-of-run summary graders can read (requests, p95, error rate by check).
   The dashboard panels then fill on their own while we talk.
2. **#67:** a README section "Demo: checks in rubric order" with the exact command for each rubric item, ready to copy.

k6 is a demo and development tool. It runs on our machine against the **local stack** (the rule in #67). It is **not** part of `deploy/prod` and is not deployed to EC2.

## 2. k6 traffic

**Files**
- `load/traffic.js`: the k6 script.
- A `k6` service in the root `docker-compose.yml`, under profile `load`. It is never started by a plain `docker compose up`, so I5 is unchanged. The image is `grafana/k6:<pinned>`, the script is mounted, and the env is `EDGE=http://edge:8000` and `MOCKS=http://mocks:4000`.
- `scripts/demo.sh traffic [seconds]` keeps its name and usage, but runs `docker compose --profile load run --rm -e DURATION=<s> k6`. The README and `docs/demo.md` keep calling the same subcommand.

**What the script does** (the same mix as today's loop, so the dashboard looks the same):
- **`setup()`**: gets the tokens from the mocks (`/users/token`; roles `client,promoter` and `client`), registers the demo promoter (201, or `already-promoter`) and creates a DRAFT event, all as `demo.sh` does.
- **Scenario `traffic`** (`constant-arrival-rate`, about 12 req/s for `DURATION`, default 60 s) mixes:

  | Call | Expected |
  |---|---|
  | `GET /events/{id}/places` as the owner | 200, or 503 while Places fails |
  | the same call with no token | 401 |
  | the same call as a client | 403 |
  | an unknown event id | 404 |
  | `GET /promoters/{promoter}` | 200 |
  | `GET /promoters/{other}` | 404 |
  | `GET /events`, public | 200 |
- **Scenario `places-fault`** (one VU, one iteration): at ⅓ of the run, `PUT /__mock/faults/places {"mode":"fail"}`; at ⅔, back to `ok`. `teardown()` always resets Places to `ok`.
- **Checks:** each call checks its expected status, so the summary shows "401 ✓ 100%", and so on.
- **Thresholds** (shown in the summary, they do not stop the run): `http_req_duration{expected_response:true}` p95 < 500 ms; failed checks < 1%.

## 3. README section (#67)

A new section **"Demo: checks in rubric order"** in the root `README.md`, after Quickstart. It follows the order of the rubric and of `docs/demo.md`, and links each heading to the explanation there. Each item has the exact commands from the repo root and one line with the expected result:

1. **Start:**
   - `docker compose up -d --build --wait`, then `down` and `up` again to show the data survives (named volumes);
   - the integrated stack: `cd deploy/integration && docker compose up -d --build --wait && bash smoke.sh`.
2. **Operations:** `eval "$(scripts/demo.sh token)"`, then one `curl` per command and query through the edge (`scripts/demo.sh flow` for the whole set).
3. **OpenAPI:** `curl localhost:3002/openapi.json` and `localhost:3001/openapi.json` (the edge does not route `/openapi.json`), plus the committed files in `openapi/` and the Redocly lint command.
4. **Security:** `scripts/demo.sh security` (401 → 403 → 403 not the owner → 200), and the `roles` claim of two tokens.
5. **Async messaging:** `scripts/demo.sh cancel-booking`; where to look (RabbitMQ UI on :15672, the logs).
6. **Resilience:** `scripts/demo.sh breaker`, `timeout`, `fallback`.
7. **Observability:**
   - `curl` of `/metrics` on each service;
   - `scripts/demo.sh traffic 120` (k6) and its summary;
   - the Grafana dashboard link;
   - opening a trace from "Slow requests" or the logs.
8. **CI, secrets, PM:**
   - links to the latest green `main` run and the earlier run that failed the gate (48771889166);
   - the gitleaks command;
   - the issues and PRs.
9. **Integration scenario:** a pointer to #39's scenario and command. If #39 is not merged yet, a placeholder line naming #39.

`docs/demo.md` stays the narrative. The README holds only commands and expected results, with no duplicated explanations. Ports come from `.env.example` defaults.

## 4. Tasks

- [x] T1. Assign #67 to frutastontas; create the branch.
- [x] T2. `load/traffic.js` (setup, two scenarios, checks, thresholds, teardown).
- [x] T3. `k6` service in `docker-compose.yml` under profile `load`; pin the image.
- [x] T4. `scripts/demo.sh traffic` calls k6; update its usage comment; the old loop is removed.
- [ ] T5. Run it against the local stack. The summary shows every check passing except the 503s during the fault phase. The dashboard shows the traffic, the 503 band and the breaker.
- [ ] T6. README section (§3), with each command run once on the local stack.
- [x] T7. `docs/demo.md` §6 and `observability/README.md` say the traffic is k6; the README "Scripts" table mentions `load/`.
- [ ] T8. PR, CI green, merge (merge commit); close #67 only if its "someone else runs it" box is ticked, else leave that box to the team.

## 5. Out of scope (pending your decision)

- SLO recording rules, the error budget and burn-rate alerts (idea 1, part C).
- `chaos.sh` and Toxiproxy (idea 1, part B).
- Exemplars and the service map (idea 2, kept in a `git stash`).
- k6 thresholds as a CI gate.
- k6 metrics written into Prometheus (`-o experimental-prometheus-rw`), for a "load generator" panel in Grafana.

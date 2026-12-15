# Event service dashboard: less clutter, links to logs and traces

- **Date:** 2026-12-15
- **Branch:** `feat/dashboard-reorg`
- **Status:** approved 2026-12-15

## 1. Intent

The Grafana dashboard "Event service" (`observability/grafana/dashboards/event-service.json`) has 26 panels in 7 rows. It is visually cluttered: the per-route panels draw one line per route, several panels are rarely looked at, and what the rubric asks for (rate, errors and p95 **per service**) sits in the last row, below the logs. Before the demo on 2026-12-16 we reorganise it so that:

- the rubric's per-service view is the first thing on screen;
- the latency histogram gets a prominent place;
- from a spike in errors you reach the matching logs (Loki) or failed traces (Tempo) in one click.

**Non-goals:** exemplars (trace ids stored in the histogram, idea 2 in the stash) and the Tempo service graph. We chose to leave them out: the rubric does not count them. No change to service code, metrics or the observability stack; only the dashboard JSON and the docs that describe it.

**Anti-goals:** losing a panel the demo script (`docs/demo.md`, README) or the report points at without updating that text; panels that silently mix services.

## 2. Approaches

- **A. Panel data links (chosen).** Config only: the error and latency panels get links that open Explore on Loki or Tempo, filtered to errors and to the time range. Lands on a list, not one exact trace. No risk to the services the day before the demo.
- **B. Exemplars.** The histogram keeps a trace id per sample; clicking a dot opens that exact trace. Needs code, tests and Prometheus config; the stashed attempt predates `observability/compose.yaml`. Not chosen (see non-goals).

## 3. Layout

One dashboard, same uid `event-service` and title (links in README and report keep working). Secondary rows start collapsed.

| Row | Panels | Notes |
| --- | --- | --- |
| **Overview per service** (open) | Request rate by service · Error rate by service · p95 latency by service | `job=~"event-api\|event-worker\|promoter-api"`. Errors from `http_errors_total` (one source for "errors" everywhere). |
| **Latency** (open) | Latency heatmap (event-api, from `http_request_duration_seconds_bucket`) · p95 of the 5 slowest routes (`topk(5, …)`, event-api) | The heatmap is the histogram itself. |
| **Resilience** (open) | Circuit breaker state · Dependency calls by outcome, with fallbacks on the same panel | Breaker openings stat dropped: the state timeline already shows each opening. The state timeline used to show `-∞+` for every state (Grafana 13 ignored the value mappings under the `thresholds` colour mode); it now uses colour mode `fixed` with range mappings, so it reads closed / half-open / open. |
| **Investigate** (open) | Errors and warnings (Loki) · Failed and slow requests (Tempo, one table: `status = error \|\| duration > 1s`) | "All logs" dropped. |
| **Messaging** (collapsed) | Outbox pending · Outbox publish rate · Messages consumed | Unchanged. |
| **Process** (collapsed) | Event loop lag · Resident memory | Legend by `job`, so each line names its service. |

Dropped: Request rate by route, Error rate (4xx, 5xx) by route-less sum, Breaker openings stat, All logs, the two separate trace tables (merged into one).

## 4. Links

Data links (Grafana `links` on the field config, opening Explore in a new tab), using the dashboard's time range:

- **Error rate by service** → "Logs of these errors" (Loki: `{service=~"event-api|event-worker"} | json | status >= 500 or level = "error"`) and "Failed traces" (Tempo TraceQL: `{ resource.service.name =~ "event-api|event-worker" && status = error }`).
- **p95 latency by service** and **Latency heatmap** → "Slow traces" (Tempo: `duration > 1s`).
- **Dependency calls by outcome** → "Failed traces" (as above).

Only the event service ships logs and traces (Alloy and OTel cover event-api and event-worker); the promoter-api series get the same links, which then show the event service's data. Each panel description says so.

## 5. Tasks

1. Rewrite `event-service.json` to the layout of §3 (unique panel ids, gridPos without overlaps, rows collapsed as listed).
2. Add the data links of §4.
3. Update the panel names in `docs/demo.md` §6, `observability/README.md` (steps 2–4) and the README observability paragraph. The report names no panels.
4. Verify: start the observability stack locally, run `scripts/demo.sh traffic`, check every panel draws data and every link opens Explore with results; screenshot for the PR.
5. PR, merge when CI is green.

## 6. Left to the builder

Exact panel sizes, colours and heatmap bucket display; link URL encoding for Grafana 13 Explore.

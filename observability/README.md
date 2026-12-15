# Observability stack

Prometheus (metrics), Tempo (traces), Loki and Alloy (logs) and a provisioned Grafana for the event service. They are defined once in `observability/compose.yaml` (services `g2-*`), included by the root `docker-compose.yml` and by the integrated system (`deploy/integration`), so they start with everything else. Local demo only: Grafana allows anonymous Editor access (Explore, where trace links open, needs it) and the admin login is `admin` / `admin`.

## Run

```bash
docker compose up --build
```

Compose sets `OTEL_SERVICE_NAME` and `OTEL_EXPORTER_OTLP_ENDPOINT=http://g2-tempo:4318` on `event-api` and `event-worker` (the integrated system: `G2_OTLP_ENDPOINT` in `deploy/integration/blocks/g2.env`). A service run outside Compose traces only if that variable is exported.

| What       | URL                                               | Host port variable (default) |
| ---------- | ------------------------------------------------- | ---------------------------- |
| Grafana    | http://localhost:3000 (dashboard "Event service") | `GRAFANA_PORT` (3000)        |
| Prometheus | http://localhost:9090                             | `PROMETHEUS_PORT` (9090)     |
| Tempo API  | http://localhost:3200                             | `TEMPO_PORT` (3200)          |
| Loki API   | http://localhost:3100                             | `LOKI_PORT` (3100)           |
| Tempo OTLP | http://localhost:4318                             | `OTLP_PORT` (4318)           |

The host ports can be overridden in `.env` like the ones of the base file. To trace a service run outside Compose, export `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` in the shell that starts it (the service does not read `.env`).

## What is collected

- **Metrics:** Prometheus scrapes the `/metrics` of `event-api`, `event-worker` and `promoter-api` every 5 s.
- **Traces:** the services export OTLP over HTTP to Tempo. Grafana links a trace to its logs (`tracesToLogsV2`).
- **Logs:** Alloy reads the Docker logs of `event-api`, `event-worker` and `mocks` through the Docker socket, extracts `level` (label) and `trace_id` (kept in the line) and pushes them to Loki. Grafana turns `trace_id` in a log line into a link to the trace.

## Demo script (5 minutes)

What works today, without feature routes:

1. Open Grafana, then the dashboard "Event service". The open rows are Overview per service (rate, errors and p95 of event-api, event-worker and promoter-api), Latency (the request duration histogram of event-api and the p95 of its 5 slowest routes), Resilience and Investigate (logs and traces). Messaging and Process start collapsed. The HTTP panels exclude `/metrics` and `/health/*`.
2. Call an unknown path a few times (`curl localhost:3002/nope`). The request and error rates of event-api rise; the 404s are counted under the route `unmatched`.
3. In the "Errors and warnings" logs panel, find the `request` log line of that 404 and click its `TraceID` link to open the trace in Tempo.
4. Where did a request fail? Set Places to slow (`curl -X PUT localhost:4000/__mock/faults/places -H 'Content-Type: application/json' -d '{"mode":"slow","delayMs":6000}'`) and run `services/event-service/scripts/smoke-booking.sh` (or call `GET /events/{id}/places` with a promoter token). The histogram shows a band at the 3 s client timeout, and the request shows up in "Failed or slow requests (traces)"; click its trace ID: the span of the call to Places took 3 s and timed out.
5. From a graph to the cause: click a point of "Error rate (4xx + 5xx) by service", "p95 latency by service", the histogram or "Dependency calls by outcome, and fallbacks". The links open Explore on the dashboard's time range with the matching error logs (Loki), failed traces or slow traces (Tempo). Only the event service sends logs and traces, so the links always show its data.
6. With Places stopped, "Circuit breaker state" turns red (open) for places and "Dependency calls by outcome, and fallbacks" shows the rejected calls and the `stored-place-copy` fallbacks served instead.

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

- **Metrics:** Prometheus scrapes `event-api:3002/metrics` and `event-worker:3002/metrics` every 5 s.
- **Traces:** the services export OTLP over HTTP to Tempo. Grafana links a trace to its logs (`tracesToLogsV2`).
- **Logs:** Alloy reads the Docker logs of `event-api`, `event-worker` and `mocks` through the Docker socket, extracts `level` (label) and `trace_id` (kept in the line) and pushes them to Loki. Grafana turns `trace_id` in a log line into a link to the trace.

## Demo script (5 minutes)

What works today, without feature routes:

1. Open Grafana, then the dashboard "Event service". Show the HTTP, Resilience, Messaging, Process, Traces and Logs rows. The HTTP panels exclude `/metrics` and `/health/*`; the error rate shows 4xx and 5xx as two series.
2. Call an unknown path a few times (`curl localhost:3002/nope`). The request rate and p95 latency panels show the traffic under the route `unmatched`.
3. In the "Errors and warnings" logs panel, find the `request` log line of that 404 and click its `TraceID` link to open the trace in Tempo.
4. Where did a request fail? Set Places to slow (`curl -X PUT localhost:4000/__mock/faults/places -H 'Content-Type: application/json' -d '{"mode":"slow","delayMs":6000}'`) and run `services/event-service/scripts/smoke-booking.sh` (or call `GET /events/{id}/places` with a promoter token). The request shows up in the "Slow requests (> 1 s)" traces panel; click its trace ID: the span of the call to Places took 3 s and timed out. With `{"mode":"fail"}` the requests land in "Requests that failed" instead.
5. The Resilience panels (circuit breaker state, dependency calls, fallbacks) populate once an owner-read endpoint (`getEventDetails`) uses `PlaceCopyRefresh`. Until then the integration test `services/event-service/test/integration/place-copy-fallback.test.ts` demonstrates the behaviour: with Places set to fail
   (`curl -X PUT localhost:4000/__mock/faults/places -H 'Content-Type: application/json' -d '{"mode":"fail"}'`) the breaker opens and the stored copy is returned and counted as a fallback.

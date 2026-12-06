# Observability stack

Opt-in Compose file that adds Prometheus (metrics), Tempo (traces), Loki and Alloy (logs) and a provisioned Grafana for the event service. Local demo only: Grafana allows anonymous Viewer access and the admin login is `admin` / `admin`.

## Run

```bash
docker compose -f docker-compose.yml -f docker-compose.observability.yml up --build
```

The override file sets `OTEL_SERVICE_NAME` and `OTEL_EXPORTER_OTLP_ENDPOINT=http://tempo:4318` on `event-api` and `event-worker`. Without it, tracing stays off.

| What       | URL                                               |
| ---------- | ------------------------------------------------- |
| Grafana    | http://localhost:3000 (dashboard "Event service") |
| Prometheus | http://localhost:9090                             |
| Tempo API  | http://localhost:3200                             |
| Loki API   | http://localhost:3100                             |

## What is collected

- **Metrics:** Prometheus scrapes `event-api:3002/metrics` and `event-worker:3002/metrics` every 5 s.
- **Traces:** the services export OTLP over HTTP to Tempo. Grafana links a trace to its logs (`tracesToLogsV2`).
- **Logs:** Alloy reads the Docker logs of `event-api`, `event-worker` and `mocks` through the Docker socket, extracts `level` (label) and `trace_id` (kept in the line) and pushes them to Loki. Grafana turns `trace_id` in a log line into a link to the trace.

## Demo script (5 minutes)

1. Open Grafana, then the dashboard "Event service". Show the HTTP, Resilience, Messaging, Process and Logs rows.
2. Make Places fail:
   `curl -X PUT localhost:4000/__mock/faults/places -H 'Content-Type: application/json' -d '{"mode":"fail"}'`
   Then call an owner read once it exists (until then, use the integration test). Show the circuit breaker go to open and the fallbacks counted.
3. In the Logs panel, click the `TraceID` link of a log line to open the trace, and from the trace open the logs of the API and the worker.

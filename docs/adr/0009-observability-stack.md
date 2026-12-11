# 0009. Observability: prom-client + Prometheus, OpenTelemetry traces to Tempo, logs to Loki, one Grafana

- **Status:** Accepted
- **Date:** 2026-12-06

## Context

The report needs at least two observability patterns with real implementations. The health check API
is already in place. For the rest we want to answer three questions about the event service: how is it
behaving (metrics), where did one request or message go (traces, including the hop through the outbox and the
broker), and what did it say (logs). The three should be viewed in one place and link to each other.

## Decision

- **Metrics:** `prom-client`, one registry per `ServiceMetrics` instance, served on `GET /metrics` by the API and
  the worker and scraped by **Prometheus**.
- **Traces:** **OpenTelemetry**, used for traces only, exported over OTLP/HTTP to **Tempo**. Auto-instrumentation
  covers HTTP, Express, undici, pg and pino. Messaging spans are written by hand (`MessageTracing`): the outbox row
  stores the W3C trace context and the AMQP message carries it as `traceparent`, so the relay's publish and the
  consumer continue the trace.
- **Logs:** pino JSON logs (with `trace_id` and `span_id`) are collected from the containers by **Grafana Alloy**
  into **Loki**.
- **One Grafana** with the datasources and a dashboard provisioned from files; a log line links to its trace and a
  trace to its logs.

The stack runs in the same `docker-compose.yml` as the services, so one `docker compose up` starts everything the
demo needs. Tracing is off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set; Compose sets it for the event service.

> **Amended 2026-12-11.** The stack first lived in a separate file, `docker-compose.observability.yml`, layered on
> the normal one. It was merged into `docker-compose.yml`: the course asks for a one-command `docker compose up`, and
> the metrics dashboards are part of the demo, so an opt-in second file only added a flag to forget.

## Alternatives considered

- **ELK/EFK for logs** — heavy, and a second UI next to the metrics and traces.
- **Jaeger for traces** — its own UI and no link to the logs.
- **OpenTelemetry for metrics too** — more moving parts than `prom-client` for the same result.
- **node-exporter** — measures the host (under Docker Desktop, the WSL VM), not the service.
- **Logs only to stdout** — no aggregation, no search across processes, no link to traces.

## Consequences

- Positive: three signals in one Grafana, correlated by trace id; the normal `docker compose up` is unchanged.
- Negative: five more containers (Prometheus, Tempo, Loki, Alloy, Grafana), only in the opt-in file. The messaging
  spans are hand-written, because the outbox decouples the publish from the request, so no auto-instrumentation
  can connect them. Outbox rows written with no active span (for example by the Event Ends job) are published
  with no span and no `traceparent`. The full stack has been validated at config level only (the backends start and
  provision); the event-service images could not be built on the author's machine, so the end-to-end demo has not
  been run.

## References

Infrastructure design (2026-12-05) §9; [`observability/README.md`](../../observability/README.md);
`services/event-service/src/adapters/observability/metrics.ts`, `tracing.ts`, `src/main/telemetry.ts`.

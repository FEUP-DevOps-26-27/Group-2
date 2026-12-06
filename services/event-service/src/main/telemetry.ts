import { register } from 'node:module';

// Preloaded with `node --import ./dist/main/telemetry.js` so it runs before any app module loads.
// Does nothing unless OTEL_EXPORTER_OTLP_ENDPOINT is set. ESM caches the module by URL, so
// api.ts and worker.ts share this instance when they import shutdownTelemetry.

let shutdownSdk: (() => Promise<void>) | undefined;

if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
  // The ESM loader hook lets the instrumentations patch modules imported with `import`.
  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);

  // Dynamic imports so nothing OpenTelemetry is loaded when tracing is off.
  const [{ NodeSDK }, { OTLPTraceExporter }, http, express, undici, pg, pino] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/exporter-trace-otlp-http'),
    import('@opentelemetry/instrumentation-http'),
    import('@opentelemetry/instrumentation-express'),
    import('@opentelemetry/instrumentation-undici'),
    import('@opentelemetry/instrumentation-pg'),
    import('@opentelemetry/instrumentation-pino'),
  ]);

  const sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME ?? 'event-service',
    traceExporter: new OTLPTraceExporter(), // reads the endpoint env var, appends /v1/traces
    instrumentations: [
      new http.HttpInstrumentation({
        ignoreIncomingRequestHook: (req) =>
          req.url?.startsWith('/health/') === true || req.url === '/metrics',
      }),
      new express.ExpressInstrumentation(),
      new undici.UndiciInstrumentation(),
      new pg.PgInstrumentation({ requireParentSpan: true }),
      new pino.PinoInstrumentation({ disableLogSending: true }),
    ],
  });
  sdk.start();
  shutdownSdk = () => sdk.shutdown();
}

const SHUTDOWN_TIMEOUT_MS = 2_000;

/** Flushes pending spans, for at most 2 s. Resolves at once when tracing is off; never rejects. */
export async function shutdownTelemetry(): Promise<void> {
  if (!shutdownSdk) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      shutdownSdk(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, SHUTDOWN_TIMEOUT_MS);
      }),
    ]);
  } catch {
    // an unreachable collector must not block shutdown
  } finally {
    clearTimeout(timer);
  }
}

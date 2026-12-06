import { SpanStatusCode, trace } from '@opentelemetry/api';
import type { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MessageTracing } from '../../../src/adapters/observability/tracing.js';
import { installTestTracing } from '../../support/tracing.js';

let exporter: InMemorySpanExporter;
beforeAll(() => {
  exporter = installTestTracing();
});
beforeEach(() => exporter.reset());

const tracer = () => trace.getTracer('test');
const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
const SPAN_ID = 'b7ad6b7169203331';
const traceparent = `00-${TRACE_ID}-${SPAN_ID}-01`;

describe('MessageTracing', () => {
  it('capture returns null when no span is active', () => {
    expect(MessageTracing.capture()).toBeNull();
  });

  it('capture inside a span returns a traceparent with that trace id', () => {
    tracer().startActiveSpan('request', (span) => {
      const carrier = MessageTracing.capture();
      span.end();
      expect(carrier?.traceparent).toContain(span.spanContext().traceId);
    });
  });

  it("publishSpan continues the carrier's trace and hands its own context to fn", async () => {
    let headers: Record<string, string> = {};
    await MessageTracing.publishSpan({ traceparent }, 'EventPublished', 'msg-1', async (h) => {
      headers = h;
    });

    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('EventPublished publish');
    expect(span?.spanContext().traceId).toBe(TRACE_ID);
    expect(span?.parentSpanContext?.spanId).toBe(SPAN_ID);
    expect(headers.traceparent).toContain(`-${span?.spanContext().spanId}-`);
    expect(headers.traceparent).toContain(TRACE_ID);
  });

  it('publishSpan with no carrier adds no span and no headers', async () => {
    let headers: Record<string, string> | undefined;
    await MessageTracing.publishSpan(null, 'EventPublished', 'msg-1', async (h) => {
      headers = h;
    });
    expect(headers).toEqual({});
    expect(exporter.getFinishedSpans()).toHaveLength(0);
  });

  it('consumeSpan continues the trace in the headers', async () => {
    let activeTrace: string | undefined;
    await MessageTracing.consumeSpan({ traceparent }, 'BookingCancelled', 'msg-1', async () => {
      activeTrace = trace.getActiveSpan()?.spanContext().traceId;
    });

    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('BookingCancelled process');
    expect(span?.parentSpanContext?.spanId).toBe(SPAN_ID);
    expect(activeTrace).toBe(TRACE_ID);
  });

  it('consumeSpan with a malformed traceparent starts a root span', async () => {
    let ran = false;
    await MessageTracing.consumeSpan(
      { traceparent: 'garbage' },
      'BookingCancelled',
      'msg-1',
      async () => {
        ran = true;
      },
    );

    expect(ran).toBe(true);
    const [span] = exporter.getFinishedSpans();
    expect(span?.parentSpanContext).toBeUndefined();
  });

  it('consumeSpan ignores non-string header values and missing headers', async () => {
    await MessageTracing.consumeSpan(
      { traceparent: Buffer.from('x') },
      'T',
      'msg-1',
      async () => undefined,
    );
    await MessageTracing.consumeSpan(undefined, 'T', 'msg-1', async () => undefined);
    expect(exporter.getFinishedSpans().map((s) => s.parentSpanContext)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it('spans carry the message id', async () => {
    await MessageTracing.publishSpan({ traceparent }, 'T', 'msg-1', async () => undefined);
    await MessageTracing.consumeSpan(undefined, 'T', 'msg-2', async () => undefined);
    expect(exporter.getFinishedSpans().map((s) => s.attributes['messaging.message.id'])).toEqual([
      'msg-1',
      'msg-2',
    ]);
  });

  it('consumeSpan without a message id sets no attribute', async () => {
    await MessageTracing.consumeSpan(undefined, 'T', undefined, async () => undefined);
    const [span] = exporter.getFinishedSpans();
    expect(span?.attributes).not.toHaveProperty('messaging.message.id');
  });

  it('setMessageId sets the attribute on the active span', async () => {
    await MessageTracing.consumeSpan(undefined, 'T', undefined, async () => {
      MessageTracing.setMessageId('from-body');
    });
    const [span] = exporter.getFinishedSpans();
    expect(span?.attributes['messaging.message.id']).toBe('from-body');
  });

  it('markFailed sets the active span to ERROR without an exception', async () => {
    await MessageTracing.consumeSpan(undefined, 'T', 'm', async () => {
      MessageTracing.markFailed('handler failed');
    });
    const [span] = exporter.getFinishedSpans();
    expect(span?.status).toMatchObject({ code: SpanStatusCode.ERROR, message: 'handler failed' });
  });

  it('markFailed with no active span does nothing', () => {
    expect(() => MessageTracing.markFailed('x')).not.toThrow();
  });

  it('spans record errors', async () => {
    const boom = new Error('boom');
    await expect(
      MessageTracing.consumeSpan(undefined, 'T', 'msg-1', async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
    await expect(
      MessageTracing.publishSpan({ traceparent }, 'T', 'msg-1', async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(2);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.events.some((e) => e.name === 'exception')).toBe(true);
    }
  });
});

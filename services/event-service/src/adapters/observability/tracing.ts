import {
  context,
  propagation,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  type Context,
  type Span,
} from '@opentelemetry/api';

export type TraceCarrier = Record<string, string>;

const TRACER_NAME = 'event-service-messaging';

/**
 * Carries the W3C trace context across the outbox row and the AMQP headers. The outbox decouples
 * the publish from the request, so the producer and consumer spans are written by hand. With no
 * SDK registered, `@opentelemetry/api` is a no-op: nothing is captured and no header is added.
 */
export class MessageTracing {
  /** W3C context of the active span, or null when there is none (tracing off). */
  static capture(): TraceCarrier | null {
    if (!trace.getActiveSpan()) return null;
    const carrier: TraceCarrier = {};
    propagation.inject(context.active(), carrier);
    return Object.keys(carrier).length > 0 ? carrier : null;
  }

  /** PRODUCER span `${type} publish`, child of `carrier`; with no carrier nothing is traced and `fn` gets no headers; `fn` gets the headers to put on the message. */
  static publishSpan<T>(
    carrier: TraceCarrier | null,
    type: string,
    messageId: string,
    fn: (headers: TraceCarrier) => Promise<T>,
  ): Promise<T> {
    // A row written with tracing off has no context: publish it untouched, with no header.
    if (!carrier) return fn({});
    const parent = propagation.extract(ROOT_CONTEXT, carrier);
    return MessageTracing.run(
      parent,
      SpanKind.PRODUCER,
      `${type} publish`,
      type,
      messageId,
      (ctx) => {
        const headers: TraceCarrier = {};
        propagation.inject(ctx, headers);
        return fn(headers);
      },
    );
  }

  /** CONSUMER span `${type} process`, child of the context in `headers` if valid, else a root; `fn` runs inside it. */
  static consumeSpan<T>(
    headers: Record<string, unknown> | undefined,
    type: string,
    messageId: string | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const carrier: TraceCarrier = {};
    for (const [key, value] of Object.entries(headers ?? {})) {
      if (typeof value === 'string') carrier[key] = value;
    }
    const parent = propagation.extract(ROOT_CONTEXT, carrier);
    return MessageTracing.run(parent, SpanKind.CONSUMER, `${type} process`, type, messageId, () =>
      fn(),
    );
  }

  /** Sets `messaging.message.id` on the active span, for a message id only known after parsing the body. */
  static setMessageId(messageId: string): void {
    trace.getActiveSpan()?.setAttribute('messaging.message.id', messageId);
  }

  /** Marks the active span (the consumer span) as failed when the work failed without throwing out of it. */
  static markFailed(message: string): void {
    trace.getActiveSpan()?.setStatus({ code: SpanStatusCode.ERROR, message });
  }

  private static async run<T>(
    parent: Context,
    kind: SpanKind,
    name: string,
    type: string,
    messageId: string | undefined,
    fn: (ctx: Context) => Promise<T>,
  ): Promise<T> {
    const span: Span = trace.getTracer(TRACER_NAME).startSpan(
      name,
      {
        kind,
        attributes: {
          'messaging.system': 'rabbitmq',
          'messaging.message.type': type,
          ...(messageId !== undefined ? { 'messaging.message.id': messageId } : {}),
        },
      },
      parent,
    );
    const ctx = trace.setSpan(parent, span);
    try {
      return await context.with(ctx, () => fn(ctx));
    } catch (error) {
      span.recordException(error instanceof Error ? error : String(error));
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  }
}

/**
 * O pedaço da API do OpenTelemetry que o Dolfinhos usa. Passe o tracer da
 * aplicação (`trace.getTracer('dolfinhos')` de `@opentelemetry/api`): o
 * toolkit não depende do pacote, e sem tracer nada é medido.
 */
export type TelemetryAttributes = Record<string, string | number | boolean>;

export interface TelemetrySpan {
  setAttribute(key: string, value: string | number | boolean): unknown;
  setAttributes(attributes: TelemetryAttributes): unknown;
  /** `code`: 1 ok, 2 erro (`SpanStatusCode`). */
  setStatus(status: { code: number; message?: string }): unknown;
  recordException(exception: Error | string): unknown;
  end(): void;
}

export interface TelemetryTracer {
  startActiveSpan<F extends (span: TelemetrySpan) => unknown>(name: string, options: { attributes?: TelemetryAttributes }, fn: F): ReturnType<F>;
}

const ERROR = 2;

/** Abre um span filho do span ativo, sem torná-lo ativo (quem chamou fecha). */
export function startSpan(tracer: TelemetryTracer | undefined, name: string, attributes: TelemetryAttributes): TelemetrySpan | undefined {
  return tracer?.startActiveSpan(name, { attributes }, (span) => span);
}

/** Roda `fn` dentro de um span ativo: o que for medido lá dentro vira filho dele. */
export async function withSpan<T>(tracer: TelemetryTracer | undefined, name: string, attributes: TelemetryAttributes, fn: (span?: TelemetrySpan) => Promise<T>): Promise<T> {
  if (!tracer) return fn();
  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (error) {
      failSpan(span, error);
      throw error;
    } finally {
      span.end();
    }
  });
}

export function failSpan(span: TelemetrySpan | undefined, error: unknown) {
  if (!span) return;
  const message = error instanceof Error ? error.message : String(error);
  span.recordException(error instanceof Error ? error : message);
  span.setStatus({ code: ERROR, message });
}

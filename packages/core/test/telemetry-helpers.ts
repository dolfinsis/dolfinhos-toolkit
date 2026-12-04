import { AsyncLocalStorage } from 'node:async_hooks';
import type { TelemetrySpan, TelemetryTracer } from '../src/index.js';

export interface RecordedSpan {
  name: string;
  parent: string | null;
  attributes: Record<string, unknown>;
  status?: { code: number; message?: string };
  ended: boolean;
}

/** Tracer de teste com contexto ativo como o do SDK do OpenTelemetry no Node (AsyncLocalStorage). */
export function fakeTracer() {
  const active = new AsyncLocalStorage<RecordedSpan>();
  const spans: RecordedSpan[] = [];
  const tracer: TelemetryTracer = {
    startActiveSpan(name, options, fn) {
      const rec: RecordedSpan = { name, parent: active.getStore()?.name ?? null, attributes: { ...options.attributes }, ended: false };
      spans.push(rec);
      const span: TelemetrySpan = {
        setAttribute: (k, v) => void (rec.attributes[k] = v),
        setAttributes: (a) => void Object.assign(rec.attributes, a),
        setStatus: (s) => void (rec.status = s),
        recordException: () => undefined,
        end: () => void (rec.ended = true),
      };
      return active.run(rec, () => fn(span)) as ReturnType<typeof fn>;
    },
  };
  return { tracer, spans, active };
}

import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { drainRun, type CoreEvent, type RunPodInput, type RunResult } from '../src/index.js';
import { runPod } from '../src/run.js';

export interface ScriptedStep {
  text?: string;
  toolCalls?: { name: string; input: unknown; id?: string }[];
  error?: string;
}

/** Modelo falso que responde cada chamada com o próximo passo do roteiro. */
export function scriptedModel(steps: ScriptedStep[], modelId = 'mock') {
  let index = 0;
  return new MockLanguageModelV4({
    modelId,
    doStream: async ({ prompt }) => {
      // Como os Claude atuais: a conversa precisa terminar numa mensagem do usuário ou num resultado de ferramenta.
      if (prompt.at(-1)?.role === 'assistant') throw new Error('This model does not support assistant message prefill.');
      const step = steps[index++] ?? { text: '(fim do roteiro)' };
      if (step.error) throw new Error(step.error);
      const chunks: any[] = [{ type: 'stream-start', warnings: [] }];
      if (step.text) {
        chunks.push(
          { type: 'text-start', id: 't1' },
          { type: 'text-delta', id: 't1', delta: step.text },
          { type: 'text-end', id: 't1' },
        );
      }
      (step.toolCalls ?? []).forEach((call, i) => {
        chunks.push({
          type: 'tool-call',
          toolCallId: call.id ?? `call_${modelId}_${index}_${i}`,
          toolName: call.name,
          input: JSON.stringify(call.input),
        });
      });
      chunks.push({
        type: 'finish',
        finishReason: { unified: step.toolCalls?.length ? 'tool-calls' : 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
      });
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
}

export async function collect<TCtx extends object>(input: RunPodInput<TCtx>) {
  const events: CoreEvent[] = [];
  const result: RunResult = await drainRun(runPod(input), (event) => {
    events.push(event);
  });
  return { events, result, types: events.map((e) => e.type) };
}

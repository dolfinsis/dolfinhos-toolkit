import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { analysisTools, chatStateFromSnapshot, createPod, defineQuery, initialChatState, reduceChatEvent, toSessionSnapshot, type DolfinhosEvent } from '../src/index.js';
import { collect, scriptedModel } from './helpers.js';

type Ctx = { actor: { type: 'user'; id: string; tenantId: string }; channel: string };
const ctx: Ctx = { actor: { type: 'user', id: 'ana', tenantId: 't1' }, channel: 'app' };

const sales = [
  { tenant: 't1', month: '2026-10', total: 1200.5, orders: 10 },
  { tenant: 't1', month: '2026-11', total: '1800', orders: 14 },
  { tenant: 't2', month: '2026-11', total: 99999, orders: 1 },
];
const seen: Array<{ tenantId: string | null; limit: number; params: unknown }> = [];
const salesByMonth = defineQuery<Ctx, z.ZodObject<{ desde: z.ZodString }>>({
  name: 'vendas_por_mes',
  title: 'Vendas por mês',
  description: 'Total vendido e pedidos por mês.',
  parameters: z.object({ desde: z.string().regex(/^\d{4}-\d{2}$/) }),
  columns: [
    { key: 'month', label: 'Mês', type: 'text' },
    { key: 'total', label: 'Total', type: 'money', currency: 'BRL' },
    { key: 'orders', label: 'Pedidos', type: 'number' },
  ],
  async run(params, { tenantId, limit }) {
    seen.push({ tenantId, limit, params });
    return sales.filter((s) => s.tenant === tenantId && s.month >= params.desde).map(({ tenant: _t, ...row }) => ({ ...row, secreto: 'não sai' }));
  },
});

describe('consultas de análise', () => {
  it('filtra pela empresa do servidor, mostra o gráfico com os dados reais e o modelo vê só o resumo', async () => {
    const tools = analysisTools([salesByMonth], { maxRows: 100 });
    // O modelo tenta passar outra empresa: o parâmetro não existe e a consulta usa a do contexto.
    const model = scriptedModel([
      { toolCalls: [{ name: 'vendas_por_mes', input: { desde: '2026-10', tenantId: 't2', mostrar: { como: 'barras', titulo: 'Vendas desde outubro', eixo: 'month' } } }] },
      { text: 'Novembro vendeu mais.' },
    ]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', capabilities: tools, agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', capabilities: { kinds: ['read'] } }] });
    const run = await collect({ pod, ctx, message: 'como foram as vendas?' });
    expect(seen.at(-1)).toEqual({ tenantId: 't1', limit: 101, params: { desde: '2026-10' } });

    const result = run.events.find((e) => e.type === 'tool.result') as Extract<DolfinhosEvent, { type: 'tool.result' }>;
    expect(result.artifact).toEqual({
      kind: 'chart',
      title: 'Vendas desde outubro',
      columns: salesByMonth.columns,
      rows: [
        { month: '2026-10', total: 1200.5, orders: 10 },
        { month: '2026-11', total: 1800, orders: 14 },
      ],
      chart: { type: 'bar', x: 'month', y: ['total', 'orders'] },
    });
    expect(result.output).toMatchObject({ total: 2, mostrado: true });
    expect(JSON.stringify(result.output)).not.toContain('secreto');
    // O modelo recebe o resumo, não o artefato.
    // (o artefato fica em providerOptions.dolfinhos, que nenhum provedor lê)
    const toModel = JSON.stringify(
      model.doStreamCalls[1]!.prompt.flatMap((m) => (m.role === 'tool' ? m.content.map((p) => (p.type === 'tool-result' ? p.output : null)) : [])),
    );
    expect(toModel).toContain('2026-11');
    expect(toModel).not.toContain('Vendas desde outubro');

    // O painel mostra na hora e depois de recarregar a conversa.
    const live = run.events.reduce(reduceChatEvent, initialChatState);
    expect(live.messages.flatMap((m) => m.tools)[0]!.artifact?.title).toBe('Vendas desde outubro');
    const restored = chatStateFromSnapshot(toSessionSnapshot({ id: 's', ...run.result }, pod));
    expect(restored.messages.flatMap((m) => m.tools)[0]!.artifact?.rows).toHaveLength(2);
  });

  it('sem "mostrar" não há artefato; o modelo vê no máximo modelRows linhas', async () => {
    const many = defineQuery<Ctx, z.ZodObject<Record<string, never>>>({
      name: 'clientes',
      title: 'Clientes',
      description: 'Clientes.',
      parameters: z.object({}),
      columns: [{ key: 'nome', label: 'Nome' }],
      run: async ({}, { limit }) => Array.from({ length: Math.min(limit, 1000) }, (_, i) => ({ nome: `Cliente ${i}` })),
    });
    const [tool] = analysisTools([many], { maxRows: 30, modelRows: 5 });
    const out = (await tool!.execute({}, ctx, { agentId: 'a', toolCallId: '1', screen: {} })) as Record<string, unknown>;
    expect(out).toMatchObject({ total: 30, truncado: expect.any(String), observacao: expect.stringContaining('5 de 30') });
    expect(out.linhas).toHaveLength(5);
    const shown = (await tool!.execute({ mostrar: { como: 'tabela', titulo: 'Clientes' } }, ctx, { agentId: 'a', toolCallId: '1', screen: {} })) as Record<string, any>;
    expect(shown.__dolfinhos_artifact).toMatchObject({ kind: 'table', note: 'Mostrando as primeiras 30 linhas.' });
    expect(shown.__dolfinhos_artifact.rows).toHaveLength(30);
    expect(() => analysisTools([{ ...many, name: 'Drop Table' }])).toThrow();
  });
});

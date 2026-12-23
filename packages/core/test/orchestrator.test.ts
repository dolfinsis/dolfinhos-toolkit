import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { capabilityInfo, createInMemoryOperatorStore, createOrchestrator, defineTool, searchCatalog, toSessionSnapshot, type AuditEntry, type CatalogEntry, type DolfinhosTool } from '../src/index.js';
import { collect, scriptedModel } from './helpers.js';

const ctx = { actor: { type: 'user' as const, id: 'ana', tenantId: 't1', roles: ['ADMIN'] }, channel: 'app' };

function catalog(executed: string[]) {
  const t = (name: string, title: string, kind: 'read' | 'create' | 'update' | 'delete', tags: string[], parameters: z.ZodObject<z.ZodRawShape> = z.object({ id: z.string() })) =>
    defineTool({
      name,
      title,
      kind,
      tags,
      description: `${title} no sistema.`,
      parameters,
      execute: (input) => {
        executed.push(`${name}:${JSON.stringify(input)}`);
        return { ok: true };
      },
    });
  return [
    t('criar_funil', 'Criar funil', 'create', ['pipes'], z.object({ nome: z.string() })),
    t('renomear_fase', 'Renomear fase', 'update', ['pipes']),
    t('excluir_fase', 'Excluir fase', 'delete', ['pipes']),
    t('ver_funil', 'Ver funil', 'read', ['pipes']),
    t('ver_contato', 'Ver contato', 'read', ['contacts']),
  ];
}

describe('searchCatalog', () => {
  it('acha por palavras, plural e acento, título primeiro', () => {
    const entries: CatalogEntry[] = catalog([]).map((tool) => ({ ...capabilityInfo(tool), title: tool.title!, description: tool.description }));
    expect(searchCatalog(entries, 'criar funis')[0]!.name).toBe('criar_funil');
    expect(searchCatalog(entries, 'renomeação de fáses').map((e) => e.name)).toContain('renomear_fase');
    expect(searchCatalog(entries, 'xyzzy')).toEqual([]);
  });
});

describe('orquestrador', () => {
  it('plano aprovado uma vez, especialista criado sob demanda, exclusão e excesso ainda perguntam', async () => {
    const executed: string[] = [];
    const audits: AuditEntry[] = [];
    const onAudit = (e: AuditEntry) => void audits.push(e);
    const orchestratorModel = scriptedModel(
      [
        { toolCalls: [{ name: 'buscar_capacidades', input: { consulta: 'criar funil fases' } }] },
        {
          text: 'Proponho este plano.',
          toolCalls: [
            {
              name: 'propor_plano',
              input: {
                passos: [
                  { descricao: 'Criar o funil Pós-venda', capacidades: ['criar_funil'] },
                  { descricao: 'Renomear as fases', capacidades: ['renomear_fase'], vezes: 2 },
                ],
              },
            },
          ],
        },
        { toolCalls: [{ name: 'delegar_tarefa', input: { objetivo: 'Criar o funil Pós-venda e renomear duas fases', capacidades: ['criar_funil', 'renomear_fase', 'excluir_fase'], nome: 'Especialista em funil' } }] },
        { text: 'Pronto: funil criado.' },
      ],
      'orq',
    );
    const workerModel = scriptedModel(
      [
        {
          toolCalls: [
            { name: 'criar_funil', input: { nome: 'Pós-venda' } },
            { name: 'renomear_fase', input: { id: 'a' } },
            { name: 'renomear_fase', input: { id: 'b' } },
          ],
        },
        { toolCalls: [{ name: 'excluir_fase', input: { id: 'c' } }] },
        { toolCalls: [{ name: 'renomear_fase', input: { id: 'd' } }] },
        { toolCalls: [{ name: 'concluir_tarefa', input: { resumo: 'Criei o funil e renomeei duas fases; a terceira foi recusada.' } }] },
      ],
      'worker',
    );
    const pod = createOrchestrator({ name: 'p', capabilities: catalog(executed), model: orchestratorModel, workerModel });

    // 1. Busca e propõe o plano: pausa para aprovar o plano inteiro.
    const r1 = await collect({ pod, ctx, message: 'crie o funil Pós-venda e renomeie as fases', onAudit });
    expect(r1.result.status).toBe('awaiting_approval');
    const planApproval = r1.events.find((e) => e.type === 'tool.approval_required');
    expect(planApproval).toMatchObject({ toolName: 'propor_plano', title: 'Plano' });
    expect((planApproval as { summary: string }).summary).toBe(
      'Plano em 2 passos:\n1. Criar o funil Pós-venda (Criar funil)\n2. Renomear as fases (Renomear fase, até 2x)\nO plano libera essas ações em qualquer registro, até o número de vezes indicado.',
    );
    // O orquestrador só vê consultas e as próprias ferramentas.
    expect(orchestratorModel.doStreamCalls[0]!.tools!.map((t) => t.name).sort()).toEqual(['buscar_capacidades', 'delegar_tarefa', 'propor_plano', 'ver_contato', 'ver_funil']);

    // 2. Aprova: delega, o especialista cria e renomeia duas vezes sem perguntar; a exclusão pausa.
    const r2 = await collect({ pod, ctx, ...r1.result, approval: { executionId: r1.result.pending!.executionId, approved: true }, onAudit });
    const spawned = r2.events.find((e) => e.type === 'agent.active' && e.agentId === 'especialista-1');
    expect(spawned).toMatchObject({ agentName: 'Especialista em funil', fromAgentId: 'orquestrador' });
    expect(executed).toEqual(['criar_funil:{"nome":"Pós-venda"}', 'renomear_fase:{"id":"a"}', 'renomear_fase:{"id":"b"}']);
    expect(r2.result).toMatchObject({ status: 'awaiting_approval', activeAgentId: 'especialista-1' });
    expect(r2.result.pending!.call.toolName).toBe('excluir_fase');
    expect(r2.result.agents).toHaveLength(1);
    expect(r2.result.plan!.remaining).toEqual({ criar_funil: 0, renomear_fase: 0 });
    // O especialista recebeu só as ações escolhidas, as consultas da área e o concluir.
    expect(workerModel.doStreamCalls[0]!.tools!.map((t) => t.name).sort()).toEqual(['concluir_tarefa', 'criar_funil', 'excluir_fase', 'renomear_fase', 'ver_funil']);

    // 3. Aprova a exclusão: o especialista é reconstruído da sessão e segue; a 3ª renomeação passa do plano e pergunta.
    const r3 = await collect({ pod, ctx, ...r2.result, approval: { executionId: r2.result.pending!.executionId, approved: true }, onAudit });
    expect(executed.at(-1)).toBe('excluir_fase:{"id":"c"}');
    expect(r3.result.pending!.call.toolName).toBe('renomear_fase');

    // 4. Recusa: o especialista conclui e devolve ao orquestrador, que responde. Plano encerrado.
    const r4 = await collect({ pod, ctx, ...r3.result, approval: { executionId: r3.result.pending!.executionId, approved: false }, onAudit });
    expect(r4.events.filter((e) => e.type === 'agent.active').at(-1)).toMatchObject({ agentId: 'orquestrador' });
    expect(r4.result).toMatchObject({ status: 'completed', activeAgentId: 'orquestrador', plan: null });
    expect(executed).toHaveLength(4);

    const planRule = audits.find((a) => a.capability === 'criar_funil')!.rule;
    expect(planRule).toMatch(/^plano:/);
    expect(audits.filter((a) => a.rule === planRule).map((a) => a.capability)).toEqual(['criar_funil', 'renomear_fase', 'renomear_fase']);
    expect(audits.find((a) => a.capability === 'excluir_fase')).toMatchObject({ decision: 'approved' });
    expect(audits.filter((a) => a.capability === 'renomear_fase').at(-1)).toMatchObject({ decision: 'rejected' });

    // O histórico restaurado mostra quem fez o quê.
    const snapshot = toSessionSnapshot({ id: 's', ...r4.result }, pod);
    expect(snapshot.messages.map((m) => m.agentName).filter(Boolean)).toContain('Especialista em funil');
    expect(snapshot.messages.flatMap((m) => m.tools.map((t) => t.title))).toContain('Criar funil');
  });

  it('delegar com ação inexistente vira erro para o orquestrador corrigir', async () => {
    const model = scriptedModel(
      [{ toolCalls: [{ name: 'delegar_tarefa', input: { objetivo: 'Apagar tudo agora', capacidades: ['apagar_tudo'] } }] }, { text: 'Não existe essa ação.' }],
      'orq',
    );
    const pod = createOrchestrator({ name: 'p', capabilities: catalog([]), model });
    const { events, result } = await collect({ pod, ctx, message: 'apague tudo' });
    expect(events.find((e) => e.type === 'tool.result')).toMatchObject({ status: 'error' });
    expect(JSON.stringify(events.find((e) => e.type === 'tool.result'))).toContain('apagar_tudo');
    expect(result.agents).toEqual([]);
  });

  it('uma nova mensagem do usuário encerra o plano anterior', async () => {
    const executed: string[] = [];
    const model = scriptedModel([{ text: 'ok' }], 'orq');
    const pod = createOrchestrator({ name: 'p', capabilities: catalog(executed), model });
    const plan = { id: 'x', steps: [], remaining: { criar_funil: 5 }, covers: ['create' as const] };
    const { result } = await collect({ pod, ctx, message: 'oi', plan });
    expect(result.plan).toBeNull();
  });

  it('a busca respeita a política: o que é negado não aparece', async () => {
    const model = scriptedModel([{ toolCalls: [{ name: 'buscar_capacidades', input: { consulta: 'excluir fase' } }] }, { text: 'ok' }], 'orq');
    const pod = createOrchestrator({ name: 'p', capabilities: catalog([]), model });
    const { events } = await collect({ pod, ctx, message: 'excluir fase', policies: [[{ match: { kind: 'delete' }, mode: 'deny' }]] });
    const output = JSON.stringify(events.find((e) => e.type === 'tool.result'));
    expect(output).not.toContain('excluir_fase');
  });
});

vi.setConfig({ testTimeout: 10_000 });

describe('revisão da Fase B', () => {
  /** Orquestrador propõe um plano com `steps`, é aprovado, delega `caps` e o especialista faz `workerCalls`. */
  async function planFlow(tools: DolfinhosTool<any>[], steps: { descricao: string; capacidades: string[]; vezes?: number }[], workerCalls: { name: string; input: unknown }[], extra: { planCoversHighRisk?: boolean; policies?: Parameters<typeof collect>[0]['policies']; delegate?: string[] } = {}) {
    const orq = scriptedModel(
      [
        { toolCalls: [{ name: 'propor_plano', input: { passos: steps } }] },
        { toolCalls: [{ name: 'delegar_tarefa', input: { objetivo: 'Executar o plano aprovado', capacidades: extra.delegate ?? [...new Set(steps.flatMap((s) => s.capacidades))] } }] },
        { text: 'fim' },
      ],
      'orq',
    );
    const worker = scriptedModel([{ toolCalls: workerCalls }, { toolCalls: [{ name: 'concluir_tarefa', input: { resumo: 'feito' } }] }], 'worker');
    const pod = createOrchestrator({ name: 'p', capabilities: tools, model: orq, workerModel: worker, ...(extra.planCoversHighRisk ? { planCoversHighRisk: true } : {}) });
    const first = await collect({ pod, ctx, message: 'vai', ...(extra.policies ? { policies: extra.policies } : {}) });
    return collect({ pod, ctx, ...first.result, approval: { executionId: first.result.pending!.executionId, approved: true }, ...(extra.policies ? { policies: extra.policies } : {}) });
  }
  const tool = (name: string, meta: Record<string, unknown> = {}) =>
    defineTool({ name, title: name, kind: 'update', tags: ['x'], description: name, parameters: z.object({ valor: z.number().optional() }), execute: () => ({ ok: name }), ...meta });

  it('o plano não cobre piso, aprovação condicional, condição por valor nem risco alto', async () => {
    const piso = await planFlow([tool('fixa', { requiresApproval: true })], [{ descricao: 'Passo do plano', capacidades: ['fixa'] }], [{ name: 'fixa', input: {} }]);
    expect(piso.result.pending?.call.toolName).toBe('fixa');

    const condicional = await planFlow(
      [tool('mover', { requiresApproval: (i: unknown) => ((i as { valor?: number }).valor ?? 0) > 1000 })],
      [{ descricao: 'Passo do plano', capacidades: ['mover'] }],
      [{ name: 'mover', input: { valor: 999_999 } }],
    );
    expect(condicional.result.pending?.call.toolName).toBe('mover');

    const porValor = await planFlow([tool('mover')], [{ descricao: 'Passo do plano', capacidades: ['mover'] }], [{ name: 'mover', input: { valor: 5_000_000 } }], {
      policies: [[{ match: { capability: 'mover' }, mode: 'auto' }, { match: { capability: 'mover' }, mode: 'ask', whenInput: ({ input }) => ((input as { valor?: number }).valor ?? 0) > 1_000_000 }]],
    });
    expect(porValor.result.pending?.call.toolName).toBe('mover');

    const alto = await planFlow([tool('perigosa', { risk: 'high' })], [{ descricao: 'Passo do plano', capacidades: ['perigosa'] }], [{ name: 'perigosa', input: {} }]);
    expect(alto.result.pending?.call.toolName).toBe('perigosa');
    const altoLiberado = await planFlow([tool('perigosa', { risk: 'high' })], [{ descricao: 'Passo do plano', capacidades: ['perigosa'] }], [{ name: 'perigosa', input: {} }], { planCoversHighRisk: true });
    expect(altoLiberado.result.status).toBe('completed');
  });

  it('nome de ação que é chave do protótipo não é coberto por um plano que não a listou', async () => {
    const r = await planFlow([tool('criar'), tool('constructor')], [{ descricao: 'Passo do plano', capacidades: ['criar'] }], [{ name: 'constructor', input: {} }], { delegate: ['criar', 'constructor'] });
    expect(r.result.pending?.call.toolName).toBe('constructor');
  });

  it('recusar o plano descarta a delegação enfileirada no mesmo passo', async () => {
    const orq = scriptedModel(
      [
        { toolCalls: [{ name: 'propor_plano', input: { passos: [{ descricao: 'Passo do plano', capacidades: ['criar_funil'] }] } }, { name: 'delegar_tarefa', input: { objetivo: 'Criar funil agora', capacidades: ['criar_funil'] } }] },
        { text: 'Ok, não faço.' },
      ],
      'orq',
    );
    const pod = createOrchestrator({ name: 'p', capabilities: catalog([]), model: orq });
    const first = await collect({ pod, ctx, message: 'vai' });
    const second = await collect({ pod, ctx, ...first.result, approval: { executionId: first.result.pending!.executionId, approved: false } });
    expect(second.result.agents).toEqual([]);
    expect(second.result.status).toBe('completed');
  });

  it('mensagem nova volta para o orquestrador, mesmo que um especialista tenha ficado ativo', async () => {
    const orq = scriptedModel([{ text: 'Sou o orquestrador.' }], 'orq');
    const pod = createOrchestrator({ name: 'p', capabilities: catalog([]), model: orq });
    const agents = [{ id: 'especialista-1', name: 'E', objective: 'antigo', capabilities: ['criar_funil'], parentId: 'orquestrador' }];
    const { events } = await collect({ pod, ctx, message: 'outra coisa', activeAgentId: 'especialista-1', agents });
    expect(events[0]).toMatchObject({ type: 'agent.active', agentId: 'orquestrador' });
  });

  it('delegações no mesmo passo entram na fila; concluir sem tentar volta uma vez; nada roda depois do concluir', async () => {
    const executed: string[] = [];
    const orq = scriptedModel(
      [
        {
          toolCalls: [
            { name: 'buscar_capacidades', input: { consulta: 'criar funil' } },
            { name: 'delegar_tarefa', input: { objetivo: 'Primeira tarefa aqui', capacidades: ['criar_funil'] } },
            { name: 'delegar_tarefa', input: { objetivo: 'Segunda tarefa aqui', capacidades: ['criar_funil'] } },
          ],
        },
        { text: 'fim' },
      ],
      'orq',
    );
    const worker = scriptedModel(
      [
        { toolCalls: [{ name: 'concluir_tarefa', input: { resumo: 'pronto' } }] },
        { toolCalls: [{ name: 'concluir_tarefa', input: { resumo: 'nada a fazer', pendente: 'faltou o nome' } }, { name: 'ver_funil', input: { id: 'x' } }] },
        { toolCalls: [{ name: 'criar_funil', input: { nome: 'Novo' } }] },
        { toolCalls: [{ name: 'concluir_tarefa', input: { resumo: 'criei o funil' } }] },
      ],
      'worker',
    );
    const pod = createOrchestrator({ name: 'p', capabilities: catalog(executed), model: orq, workerModel: worker });
    const r1 = await collect({ pod, ctx, message: 'vai' });
    // A criação pede aprovação: a fila sobrevive à pausa entre as duas execuções.
    expect(r1.result.pending!.call.toolName).toBe('criar_funil');
    const r2 = await collect({ pod, ctx, ...r1.result, approval: { executionId: r1.result.pending!.executionId, approved: true } });
    const events = [...r1.events, ...r2.events.slice(1)];
    const result = r2.result;
    const results = (name: string) => events.filter((e) => e.type === 'tool.result' && e.toolName === name) as Array<{ status: string; output: any }>;
    expect(results('delegar_tarefa').map((e) => e.status)).toEqual(['success', 'success']);
    expect(results('delegar_tarefa')[1]!.output).toMatchObject({ na_fila: true });
    expect(events.filter((e) => e.type === 'agent.active').map((e) => (e as { agentId: string }).agentId)).toEqual(['orquestrador', 'especialista-1', 'especialista-2', 'orquestrador']);
    expect(executed).toEqual(['criar_funil:{"nome":"Novo"}']); // ver_funil depois do concluir não rodou
    const [bounced, empty, done] = results('concluir_tarefa');
    expect(bounced!.status).toBe('error');
    expect(bounced!.output.error).toMatch(/não chamou nenhuma das suas ações de alteração \(criar_funil\)/);
    expect(empty!.output).toMatchObject({ alteracoes: 0 });
    expect(empty!.output.aviso).toMatch(/sem nenhuma alteração/);
    expect(done!.output).toMatchObject({ alteracoes: 1 });
    expect(done!.output.aviso).toBeUndefined();
    expect(result.agents!.map((a) => a.queued)).toEqual([undefined, undefined]);

    // O especialista vê o pedido e só o próprio trabalho: nada das chamadas do chefe.
    const first = JSON.stringify(worker.doStreamCalls[0]!.prompt.slice(1));
    expect(first).toContain('vai');
    expect(first).not.toContain('buscar_capacidades');
    expect(first).not.toContain('delegar_tarefa');
    const second = JSON.stringify(worker.doStreamCalls[2]!.prompt.slice(1));
    expect(second).not.toContain('nada a fazer'); // trabalho do especialista-1
    // O chefe vê o trabalho dos especialistas como registro, não como chamadas dele.
    const chief = orq.doStreamCalls[1]!.prompt;
    const chiefCalls = chief.flatMap((m) => (m.role === 'assistant' && typeof m.content !== 'string' ? m.content.filter((p) => p.type === 'tool-call').map((p: any) => p.toolName) : []));
    expect(chiefCalls).toEqual(['buscar_capacidades', 'delegar_tarefa', 'delegar_tarefa']);
    expect(JSON.stringify(chief)).toContain('[Registro: Especialista (especialista, não você)]');
    expect(JSON.stringify(chief)).toContain('criei o funil');
  });

  it('ação de especialista chamada pelo chefe, ou do chefe chamada pelo especialista, explica o caminho', async () => {
    const orq = scriptedModel(
      [{ toolCalls: [{ name: 'criar_funil', input: { nome: 'x' } }] }, { toolCalls: [{ name: 'delegar_tarefa', input: { objetivo: 'Criar o funil x', capacidades: ['criar_funil'] } }] }],
      'orq',
    );
    const worker = scriptedModel([{ toolCalls: [{ name: 'delegar_tarefa', input: { objetivo: 'outra coisa', capacidades: ['criar_funil'] } }, { name: 'excluir_fase', input: { id: 'a' } }] }], 'worker');
    const pod = createOrchestrator({ name: 'p', capabilities: catalog([]), model: orq, workerModel: worker, maxTurns: 3 });
    const { events } = await collect({ pod, ctx, message: 'vai' });
    const errors = events.filter((e) => e.type === 'tool.result' && e.status === 'error').map((e) => (e as { output: { error: string } }).output.error);
    expect(errors[0]).toMatch(/criar_funil indisponível para você, mas não é falta de permissão.*delegar_tarefa/);
    expect(errors[1]).toMatch(/delegar_tarefa indisponível: você é o especialista/);
    expect(errors[2]).toMatch(/excluir_fase indisponível: não está entre as ações desta tarefa/);
  });

  it('mensagem nova tira da fila o que não começou', async () => {
    const pod = createOrchestrator({ name: 'p', capabilities: catalog([]), model: scriptedModel([{ text: 'ok' }], 'orq') });
    const agents = [{ id: 'especialista-1', name: 'E', objective: 'esperando', capabilities: ['criar_funil'], parentId: 'orquestrador', queued: true }];
    const { result } = await collect({ pod, ctx, message: 'outra coisa', agents });
    expect(result.agents![0]!.queued).toBeUndefined();
  });

  it('texto longo no plano e na delegação é cortado em vez de recusado', async () => {
    const longo = 'x'.repeat(400);
    const orq = scriptedModel(
      [{ toolCalls: [{ name: 'propor_plano', input: { passos: [{ descricao: longo, capacidades: ['criar_funil'] }] } }] }],
      'orq',
    );
    const pod = createOrchestrator({ name: 'p', capabilities: catalog([]), model: orq });
    const { events } = await collect({ pod, ctx, message: 'plano' });
    const approval = events.find((e) => e.type === 'tool.approval_required') as { summary?: string } | undefined;
    expect(approval).toBeDefined();
    expect(approval!.summary).toContain(`${'x'.repeat(299)}…`);
    expect(approval!.summary).not.toContain('x'.repeat(300));
  });

  it('a busca casa plurais e as ferramentas internas ignoram regras de leitura', async () => {
    const entries: CatalogEntry[] = catalog([]).map((t) => ({ ...capabilityInfo(t), title: t.title!, description: t.description }));
    expect(searchCatalog(entries, 'fases').map((e) => e.name)).toContain('renomear_fase');
    expect(searchCatalog(entries, 'funis').map((e) => e.name)).toContain('criar_funil');

    const model = scriptedModel([{ text: 'ok' }], 'orq');
    const pod = createOrchestrator({ name: 'p', capabilities: catalog([]), model });
    await collect({ pod, ctx, message: 'oi', policies: [[{ match: { kind: 'read' }, mode: 'deny' }]] });
    expect(model.doStreamCalls[0]!.tools!.map((t) => t.name).sort()).toEqual(['buscar_capacidades', 'delegar_tarefa', 'propor_plano']);
  });
});

describe("createOrchestrator com delegation: 'auto'", () => {
  const toolNames = (model: ReturnType<typeof scriptedModel>, call = 0) => (model.doStreamCalls[call]!.tools ?? []).map((t) => t.name);

  it('altera direto, sem especialista, e a alteração continua pedindo aprovação', async () => {
    const executed: string[] = [];
    const model = scriptedModel([{ toolCalls: [{ name: 'criar_funil', input: { nome: 'Vendas' } }] }, { text: 'Criado.' }]);
    const pod = createOrchestrator({ name: 'p', capabilities: catalog(executed), model, delegation: 'auto' });

    const first = await collect({ pod, ctx, message: 'cria o funil Vendas' });
    expect(first.result.status).toBe('awaiting_approval');
    expect(executed).toEqual([]);
    expect(toolNames(model)).toEqual(expect.arrayContaining(['propor_plano', 'criar_funil', 'excluir_fase', 'ver_funil']));
    expect(toolNames(model)).not.toContain('delegar_tarefa');
    expect(toolNames(model)).not.toContain('buscar_capacidades');
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt) + JSON.stringify(model.doStreamCalls[0]!.tools)).not.toMatch(/delegar_tarefa|buscar_capacidades/);

    const pending = first.result.pending!;
    const second = await collect({ pod, ctx, messages: first.result.messages, pending, approval: { executionId: pending.executionId, approved: true } });
    expect(second.result.status).toBe('completed');
    expect(executed).toEqual(['criar_funil:{"nome":"Vendas"}']);
    expect(model.doStreamCalls).toHaveLength(2);
    expect(second.result.agents).toEqual([]);
  });

  it('o plano aprovado libera as ações do próprio assistente, mas não a exclusão', async () => {
    const executed: string[] = [];
    const model = scriptedModel([
      { toolCalls: [{ name: 'propor_plano', input: { passos: [{ descricao: 'Renomear e excluir', capacidades: ['renomear_fase', 'excluir_fase'] }] } }] },
      { toolCalls: [{ name: 'renomear_fase', input: { id: '1' } }, { name: 'excluir_fase', input: { id: '2' }, id: 'x' }] },
    ]);
    const pod = createOrchestrator({ name: 'p', capabilities: catalog(executed), model, delegation: 'auto' });
    const first = await collect({ pod, ctx, message: 'renomeia a 1 e exclui a 2' });
    const pending = first.result.pending!;
    const second = await collect({ pod, ctx, messages: first.result.messages, pending, approval: { executionId: pending.executionId, approved: true } });
    expect(executed).toEqual(['renomear_fase:{"id":"1"}']);
    expect(second.result.pending?.call.toolName).toBe('excluir_fase');
  });

  it('com operadores, continua podendo acionar a equipe', async () => {
    const model = scriptedModel([{ text: 'oi' }]);
    const pod = createOrchestrator({ name: 'p', capabilities: catalog([]), model, delegation: 'auto', operators: { store: createInMemoryOperatorStore() } });
    await collect({ pod, ctx, message: 'oi' });
    expect(toolNames(model)).toEqual(expect.arrayContaining(['acionar_operador', 'propor_operador', 'criar_funil']));
    expect(JSON.stringify(model.doStreamCalls[0]!.tools)).not.toMatch(/delegar_tarefa|buscar_capacidades/);
  });

  it('delega quando o catálogo passa de 40 ações', async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => defineTool({ name: `acao_${i}`, kind: 'update', description: 'x', parameters: z.object({}), execute: () => 1 }));
    for (const [size, delegates] of [[40, false], [41, true]] as const) {
      const model = scriptedModel([{ text: 'oi' }]);
      await collect({ pod: createOrchestrator({ name: 'p', capabilities: many(size), model, delegation: 'auto' }), ctx, message: 'oi' });
      expect(toolNames(model).includes('delegar_tarefa')).toBe(delegates);
      expect(toolNames(model).includes('acao_0')).toBe(!delegates);
    }
  });
});

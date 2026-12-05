import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeCron, DolfinhosStudio, StudioProvider, type ApprovalItem, type BoardTask, type Connector, type MemoryItem, type Operator, type Settings } from '../src/index.js';

afterEach(cleanup);

/** Um servidor falso das rotas `/dolfinhos/*`, em memória. */
function fakeServer() {
  let settings: Settings = { rules: [], automations: [{ id: 'velha', event: 'card.created', instruction: 'Anote algo útil.' }] };
  let approvals: ApprovalItem[] = [
    {
      sessionId: 'bot:c1:m1',
      pod: 'bot',
      actor: { type: 'service', id: 'assistente', name: 'Assistente' },
      channel: 'bot',
      meta: { contato: 'Zé', conversationId: 'c1' },
      pendingApproval: { executionId: 'e1', toolName: 'agendar_atividade', title: 'Agendar atividade', summary: 'Ligação com Zé amanhã 15:00', args: { tipo: 'CALL' } },
      updatedAt: '2026-12-01T18:00:00.000Z',
    },
  ];
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  let key: string | null = null;
  const op = (id: string, extra: Partial<Operator>): Operator => ({
    id,
    name: id,
    role: 'x',
    avatar: { shape: 'square', color: '#2563eb' },
    capabilities: [],
    restrictions: [],
    status: 'active',
    createdBy: { type: 'system', id: 'dolfinhos' },
    version: 1,
    createdAt: '2026-12-01T18:00:00.000Z',
    updatedAt: '2026-12-01T18:00:00.000Z',
    ...extra,
  });
  let operators: Operator[] = [
    op('chefe', { name: 'Dolfinho', role: 'Operador-chefe' }),
    op('cobranca', { name: 'Cobrança', role: 'Financeiro', status: 'proposed', reason: 'Segunda via toda semana.', capabilities: [{ tags: ['financeiro'] }] }),
  ];
  let chosen: { provider: string; models: Record<string, string> } | null = null;
  let connector: Connector = {
    id: 'whatsapp-cloud',
    label: 'WhatsApp (API oficial da Meta)',
    description: 'Envia mensagens pelo número da empresa.',
    helpUrl: 'https://developers.facebook.com/docs/whatsapp/cloud-api/get-started',
    fields: [
      { name: 'phoneNumberId', label: 'Id do número' },
      { name: 'accessToken', label: 'Token de acesso', secret: true },
    ],
    status: 'off',
    values: {},
    actions: [{ name: 'whatsapp_enviar', title: 'Enviar WhatsApp' }],
    inbound: { kind: 'webhook', active: true, path: '/inbound/whatsapp-cloud/t1', steps: [{ label: 'URL de retorno', value: '{url}' }, { label: 'Token de verificação', value: 'verif-123' }] },
  };
  let memory: MemoryItem[] = [
    {
      id: 'm1',
      kind: 'procedure',
      scope: { type: 'tenant', id: '' },
      audience: 'internal',
      title: 'Segunda via de boleto',
      text: 'Conferir o CPF\nGerar a segunda via\nEnviar por e-mail',
      status: 'proposed',
      expiresAt: null,
      reason: 'Pedem toda semana.',
      createdAt: '2026-12-01T18:00:00.000Z',
      updatedAt: '2026-12-01T18:00:00.000Z',
      createdBy: { type: 'operator', id: 'cobranca' },
    },
  ];
  let tasks: BoardTask[] = [
    {
      id: 't1',
      title: 'Fechar o mês',
      status: 'open',
      assignee: null,
      parentId: null,
      dueAt: '2026-12-31T21:00:00.000Z',
      nextCheckAt: null,
      notes: [],
      runs: 0,
      createdBy: null,
      createdAt: '2026-12-01T18:00:00.000Z',
      updatedAt: '2026-12-01T18:00:00.000Z',
      version: 1,
    },
    {
      id: 't2',
      title: 'Cobrar fatura 12',
      status: 'waiting',
      assignee: { type: 'operator', id: 'cobranca' },
      parentId: 't1',
      dueAt: '2026-12-01T21:00:00.000Z',
      nextCheckAt: null,
      checkpoint: 'E-mail enviado, sem resposta',
      notes: [{ at: '2026-12-02T10:00:00.000Z', by: 'cobranca', text: 'O cliente pediu desconto; preciso de alguém para decidir.' }],
      runs: 2,
      createdBy: null,
      createdAt: '2026-12-01T18:00:00.000Z',
      updatedAt: '2026-12-02T10:00:00.000Z',
      version: 4,
    },
  ];
  let live: ReadableStreamDefaultController<Uint8Array> | null = null;
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(url), 'http://app');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: u.pathname + u.search, body });
    const path = u.pathname.replace('/dolfinhos', '');
    if (path === '/approvals' && method === 'GET') return json(approvals);
    if (path.startsWith('/approvals/') && method === 'POST') {
      approvals = [];
      return json({ status: 'completed', text: 'Ligação confirmada!' });
    }
    if (path === '/settings' && method === 'GET') return json(settings);
    if (path === '/settings' && method === 'PUT') {
      settings = { ...body, updatedAt: '2026-12-01T19:00:00.000Z' };
      return json(settings);
    }
    if (path === '/capabilities')
      return json([
        { name: 'cards_remove', title: 'Excluir negócio', description: '', kind: 'delete', risk: 'high', tags: [] },
        { name: 'tickets_list', title: 'Ver chamados', description: '', kind: 'read', risk: 'low', tags: ['chamados'] },
      ]);
    if (path === '/operators' && method === 'GET') return json(operators);
    if (path === '/operators' && method === 'POST') {
      const current = operators.find((o) => o.id === body.id);
      if (current && current.version !== body.version) return json({ error: { message: 'O operador foi alterado por outra pessoa.' } }, 409);
      const saved = op(body.id ?? body.name.toLowerCase(), { ...current, ...body, version: (current?.version ?? 0) + 1, status: body.status ?? current?.status ?? 'active' });
      operators = [...operators.filter((o) => o.id !== saved.id), saved];
      return json(saved);
    }
    if (path === '/schedules') return json((settings.schedules ?? []).map((x) => ({ id: x.id, nextRunAt: x.enabled === false ? null : '2026-12-07T11:00:00.000Z' })));
    if (path === '/memory-items' && method === 'GET') return json(memory);
    if (path === '/memory-items' && method === 'POST') {
      const saved = { ...memory.find((m) => m.id === body.id), ...body, id: body.id ?? `m${memory.length + 1}`, updatedAt: '2026-12-02T10:00:00.000Z', createdAt: '2026-12-02T10:00:00.000Z', createdBy: null };
      memory = [...memory.filter((m) => m.id !== saved.id), saved];
      return json(saved);
    }
    if (path === '/stream') {
      return new Response(
        new ReadableStream({
          start(c) {
            live = c;
            c.enqueue(new TextEncoder().encode(': ok\n\n'));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }
    if (path === '/board' && method === 'GET') return json(tasks);
    if (path === '/board' && method === 'POST') {
      const current = tasks.find((t) => t.id === body.id);
      if (current && current.version !== body.version) return json({ error: { message: 'A tarefa foi alterada.' } }, 409);
      const { note, ...rest } = body;
      const base = current ?? { ...tasks[0]!, id: `t${tasks.length + 1}`, assignee: null, parentId: null, dueAt: null, notes: [], status: 'open' as const, version: 0 };
      const saved: BoardTask = { ...base, ...rest, notes: note ? [...base.notes, { at: '2026-12-03T10:00:00.000Z', by: 'ana', text: note }] : base.notes, version: base.version + 1 };
      tasks = [...tasks.filter((t) => t.id !== saved.id), saved];
      return json(saved);
    }
    if (path === '/facts') return json([]);
    if (path === '/events') return json([{ name: 'card.created', description: 'Um negócio foi criado' }]);
    if (path === '/models' && method === 'GET') {
      return json({
        roles: [{ name: 'assistente', label: 'Assistente' }, { name: 'bot', label: 'Bot de atendimento' }],
        providers: [{ name: 'deepseek', label: 'DeepSeek', configured: !!key }],
        chosen,
        active: chosen ? { ...chosen, source: 'empresa' } : { provider: 'deepseek', models: { assistente: 'deepseek-flash', bot: 'deepseek-flash' }, source: 'plataforma' },
      });
    }
    if (path === '/models/deepseek/available') return json([{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }]);
    if (path === '/models' && method === 'PUT') {
      chosen = body;
      return json(body);
    }
    if (path === '/credentials' && method === 'GET') return json([{ name: 'deepseek', label: 'DeepSeek', configured: !!key, ...(key ? { last4: key.slice(-4), updatedAt: '2026-12-01T19:00:00.000Z' } : {}) }]);
    if (path === '/credentials/deepseek' && method === 'PUT') {
      if (!String(body.value).endsWith('ok')) return json({ error: { message: 'A DeepSeek recusou esta chave.' } }, 400);
      key = body.value;
      return json({ name: 'deepseek', last4: key!.slice(-4) });
    }
    if (path === '/connectors' && method === 'GET') return json([connector]);
    if (path === '/connectors/whatsapp-cloud/test') return json(body.values.accessToken === 'token-bom-9876' ? { ok: true } : { ok: false, message: 'A Meta recusou o token.' });
    if (path === '/connectors/whatsapp-cloud' && method === 'PUT') {
      if (body.values.accessToken !== 'token-bom-9876') return json({ error: { message: 'A Meta recusou o token.' } }, 400);
      connector = { ...connector, status: 'on', values: { phoneNumberId: body.values.phoneNumberId, accessToken: '••••9876' } };
      return json(connector);
    }
    if (path === '/connectors/whatsapp-cloud/enabled') {
      connector = { ...connector, status: body.enabled ? 'on' : 'paused' };
      return json(connector);
    }
    return json({ error: { message: 'não encontrado' } }, 404);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls, settings: () => settings, tasks: () => tasks,
    addTask: (task: BoardTask) => void (tasks = [...tasks, task]),
    push: (type: string) => live!.enqueue(new TextEncoder().encode(`event: ${type}\ndata: {}\n\n`)),
  };
}

const renderStudio = (server: ReturnType<typeof fakeServer>, props: Parameters<typeof DolfinhosStudio>[0] = {}) =>
  render(
    <StudioProvider fetch={server.fetch} headers={() => ({ authorization: 'Bearer x' })}>
      <DolfinhosStudio {...props} />
    </StudioProvider>,
  );

describe('Dolfinhos Studio', () => {
  it('aprova um pedido do bot e mostra a resposta enviada ao cliente', async () => {
    const server = fakeServer();
    renderStudio(server);
    expect(await screen.findByText('Ligação com Zé amanhã 15:00')).toBeTruthy();
    // O número da aba vem logo depois da lista (um efeito), não no mesmo render.
    await waitFor(() => expect(screen.getByRole('tab', { name: /Aprovações/ }).textContent).toContain('1'));
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar' }));
    expect(await screen.findByText(/Resposta enviada ao cliente: “Ligação confirmada!”/)).toBeTruthy();
    expect(server.calls.find((c) => c.method === 'POST')).toMatchObject({ path: '/dolfinhos/approvals/bot%3Ac1%3Am1', body: { executionId: 'e1', approved: true } });
    expect(await screen.findByText('Nenhum pedido esperando')).toBeTruthy();
    // O cabeçalho de login vai em cada pedido.
    expect((server.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1].headers).toMatchObject({ authorization: 'Bearer x' });
  });

  it('as abas andam pelas setas do teclado', async () => {
    renderStudio(fakeServer());
    const first = screen.getByRole('tab', { name: /Aprovações/ });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    const team = screen.getByRole('tab', { name: 'Tarefas' });
    expect(team.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(team);
    fireEvent.keyDown(team, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Auditoria' }).getAttribute('aria-selected')).toBe('true');
  });

  it('operadores: ativa a proposta do chefe e cria um operador com área e restrições', async () => {
    const server = fakeServer();
    renderStudio(server, { defaultSection: 'operators' });
    expect(await screen.findByText('Motivo: Segunda via toda semana.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ativar' }));
    expect(await screen.findByText('Cobrança entrou na equipe.')).toBeTruthy();
    expect(server.calls.find((c) => c.method === 'POST')!.body).toMatchObject({ id: 'cobranca', version: 1, status: 'active', capabilities: [{ tags: ['financeiro'] }] });
    // O chefe não pode ser pausado nem arquivado pela tela.
    expect(screen.getAllByRole('button', { name: 'Pausar' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Novo operador' }));
    const form = screen.getByRole('form', { name: 'Novo operador' });
    const create = within(form).getByRole('button', { name: 'Criar operador' }) as HTMLButtonElement;
    fireEvent.change(within(form).getByLabelText('Nome'), { target: { value: 'Marina' } });
    fireEvent.change(within(form).getByLabelText('Função'), { target: { value: 'Atendimento N1' } });
    // Sem área, não cria: o operador não teria nenhuma ação.
    expect(create.disabled).toBe(true);
    fireEvent.click(await within(form).findByLabelText('chamados'));
    fireEvent.click(within(form).getByLabelText('Seixo'));
    fireEvent.click(within(form).getByLabelText('Violeta'));
    fireEvent.change(within(form).getByLabelText(/Nunca faça/), { target: { value: 'Nunca prometa prazo.\n\n  Nunca envie boleto.  ' } });
    fireEvent.change(within(form).getByLabelText('Ações por vez'), { target: { value: '5' } });
    fireEvent.change(within(form).getByLabelText('Custo máximo em 24 horas'), { target: { value: '2.5' } });
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    expect(await screen.findByText('Operador criado e ativo.')).toBeTruthy();
    expect(server.calls.at(-2)!.body).toMatchObject({
      name: 'Marina',
      role: 'Atendimento N1',
      avatar: { shape: 'pebble', color: '#7c3aed' },
      capabilities: [{ tags: ['chamados'], kinds: ['read'] }],
      restrictions: ['Nunca prometa prazo.', 'Nunca envie boleto.'],
      // Em branco não vai: vale só o limite da empresa.
      limits: { actionsPerRun: 5, dailyCost: 2.5 },
    });
    // Na lista, o rosto é decorativo: o nome já está escrito ao lado.
    expect(screen.getByText('· Atendimento N1')).toBeTruthy();
  });

  it('memória: aprova a proposta de um operador e cria uma restrição que bloqueia uma ação', async () => {
    const server = fakeServer();
    renderStudio(server, { defaultSection: 'memory' });
    expect(await screen.findByText('Por quê: Pedem toda semana.')).toBeTruthy();
    expect(screen.getByText('Para revisar (1)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar' }));
    expect(await screen.findByText('“Segunda via de boleto” aprovada. Os operadores já seguem.')).toBeTruthy();
    expect(server.calls.find((c) => c.method === 'POST')!.body).toMatchObject({ id: 'm1', status: 'active' });
    expect(screen.queryByText(/Para revisar/)).toBeNull();
    expect(screen.getByText('Segunda via de boleto')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Nova memória' }));
    const form = screen.getByRole('form', { name: 'Nova memória' });
    fireEvent.change(within(form).getByLabelText('Tipo'), { target: { value: 'restriction' } });
    fireEvent.change(within(form).getByLabelText('Título'), { target: { value: 'Exclusões' } });
    fireEvent.change(within(form).getByLabelText('Texto'), { target: { value: 'Nunca excluir negócios: arquive.' } });
    // Só ações que alteram algo podem ser bloqueadas.
    const block = (await within(form).findByLabelText(/Bloquear de verdade/)) as HTMLSelectElement;
    await waitFor(() => expect([...block.options].map((o) => o.textContent)).toEqual(['Não bloquear nenhuma ação', 'Excluir negócio']));
    fireEvent.change(block, { target: { value: 'cards_remove' } });
    fireEvent.change(within(form).getByLabelText('Vale até (opcional)'), { target: { value: '2027-01-31' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Memória criada. Vale a partir da próxima mensagem.')).toBeTruthy();
    expect(server.calls.at(-2)!.body).toMatchObject({
      kind: 'restriction',
      scope: { type: 'tenant', id: '' },
      title: 'Exclusões',
      status: 'active',
      deny: { capability: 'cards_remove' },
      expiresAt: new Date('2027-01-31T23:59:59').toISOString(),
    });
    expect(screen.getByText('Bloqueia Excluir negócio')).toBeTruthy();
  });

  it('nova regra e limite de gasto são gravados sem apagar as automações', async () => {
    const server = fakeServer();
    renderStudio(server, { defaultSection: 'behavior', currency: 'USD' });
    fireEvent.click(await screen.findByRole('button', { name: 'Nova regra' }));
    const form = screen.getByRole('group', { name: 'Nova regra' });
    fireEvent.change(within(form).getByLabelText('Para quê'), { target: { value: 'cap:cards_remove' } });
    fireEvent.change(within(form).getByLabelText('Quem'), { target: { value: 'service' } });
    fireEvent.change(within(form).getByLabelText('Decisão'), { target: { value: 'deny' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Adicionar regra' }));
    expect(screen.getByText('Bots e automações · Excluir negócio')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Limite mensal (USD)'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    await waitFor(() => expect(server.settings().budget).toEqual({ monthly: 50 }));
    expect(server.settings().rules).toEqual([{ mode: 'deny', match: { capability: 'cards_remove', actorType: 'service' } }]);
    expect(server.settings().automations).toHaveLength(1);
  });

  it('permite criar regra específica para o canal MCP', async () => {
    const server = fakeServer();
    renderStudio(server, { defaultSection: 'behavior' });
    fireEvent.click(await screen.findByRole('button', { name: 'Nova regra' }));
    const form = screen.getByRole('group', { name: 'Nova regra' });
    fireEvent.change(within(form).getByLabelText('Para quê'), { target: { value: 'kind:create' } });
    fireEvent.change(within(form).getByLabelText('Canal'), { target: { value: 'mcp' } });
    fireEvent.change(within(form).getByLabelText('Decisão'), { target: { value: 'auto' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Adicionar regra' }));
    expect(screen.getByText('no canal MCP · Criar')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    await waitFor(() => expect(server.settings().rules).toEqual([{ mode: 'auto', match: { kind: 'create', channel: 'mcp' } }]));
  });

  it('chave de IA: testa antes de salvar, mostra o erro do provedor e depois só o final da chave', async () => {
    const server = fakeServer();
    renderStudio(server, { section: 'keys' });
    const input = await screen.findByLabelText('Chave de API');
    expect(input.getAttribute('type')).toBe('password');
    fireEvent.change(input, { target: { value: 'sk-chave-ruim' } });
    fireEvent.click(screen.getByRole('button', { name: 'Testar e salvar' }));
    expect(await screen.findByText('A DeepSeek recusou esta chave.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Chave de API'), { target: { value: 'sk-chave-boa-ok' } });
    fireEvent.click(screen.getByRole('button', { name: 'Testar e salvar' }));
    expect(await screen.findByText(/Chave testada e salva/)).toBeTruthy();
    expect(await screen.findByText('…a-ok')).toBeTruthy();
    expect(screen.queryByLabelText('Chave de API')).toBeNull();
    expect(document.body.textContent).not.toContain('sk-chave-boa');
    expect(screen.getByText(/Em uso: DeepSeek \(conta de IA da plataforma\)/)).toBeTruthy();

    // Chave nova de um provedor que não está em uso: a escolha dos modelos já abre.
    const bot = await screen.findByLabelText('Bot de atendimento');
    await waitFor(() => expect((bot as HTMLSelectElement).value).toBe('deepseek-flash'));
    fireEvent.change(bot, { target: { value: 'deepseek-v4-pro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Usar estes modelos' }));
    expect(await screen.findByText('Pronto: esta empresa agora usa DeepSeek.')).toBeTruthy();
    expect(server.calls.find((c) => c.method === 'PUT' && c.path === '/dolfinhos/models')?.body).toEqual({
      provider: 'deepseek',
      models: { assistente: 'deepseek-flash', bot: 'deepseek-v4-pro' },
    });
    expect(await screen.findByText(/Em uso: DeepSeek \(chave da empresa\)/)).toBeTruthy();
  });

  it('conectores: configura, mostra o erro do teste, liga sem expor o token e desliga', async () => {
    const server = fakeServer();
    renderStudio(server, { section: 'connectors' });
    expect(await screen.findByText('Dá aos operadores: Enviar WhatsApp')).toBeTruthy();
    expect(screen.getByText('Não configurado')).toBeTruthy();
    expect(screen.getByText(/Também responde às mensagens que chegam/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Configurar' }));
    const link = screen.getByRole('link', { name: 'Como conseguir estes dados' });
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    const ligar = screen.getByRole('button', { name: 'Testar e ligar' }) as HTMLButtonElement;
    expect(ligar.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Id do número'), { target: { value: '123456789' } });
    const token = screen.getByLabelText('Token de acesso');
    expect(token.getAttribute('type')).toBe('password');
    fireEvent.change(token, { target: { value: 'token-ruim' } });
    fireEvent.click(screen.getByRole('button', { name: 'Só testar' }));
    expect(await screen.findByText('A Meta recusou o token.')).toBeTruthy();
    fireEvent.change(token, { target: { value: 'token-bom-9876' } });
    fireEvent.click(screen.getByRole('button', { name: 'Só testar' }));
    expect(await screen.findByText('Funcionou. Já pode ligar.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Testar e ligar' }));
    expect(await screen.findByText(/Testado e ligado/)).toBeTruthy();
    expect(screen.getByText('Ligado')).toBeTruthy();
    expect(document.body.textContent).not.toContain('token-bom');

    // Recebe: o endereço completo do webhook e o token, prontos para copiar.
    expect(screen.getByText('Recebendo')).toBeTruthy();
    const url = screen.getByLabelText('URL de retorno') as HTMLInputElement;
    expect(url.value).toBe(new URL('/dolfinhos/inbound/whatsapp-cloud/t1', window.location.href).href);
    expect((screen.getByLabelText('Token de verificação') as HTMLInputElement).value).toBe('verif-123');
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    fireEvent.click(screen.getAllByRole('button', { name: 'Copiar' })[0]!);
    expect(await screen.findByRole('button', { name: 'Copiado' })).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(url.value);

    // Editar de novo: o token salvo não volta; em branco, o servidor mantém.
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    expect((screen.getByLabelText('Token de acesso') as HTMLInputElement).value).toBe('');
    expect(screen.getByText(/Salvo: ••••9876/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

    fireEvent.click(screen.getByRole('button', { name: 'Desligar' }));
    expect(await screen.findByText(/Desligado. Os dados continuam salvos/)).toBeTruthy();
    expect(screen.getByText('Só envia')).toBeTruthy();
    expect(server.calls.find((c) => c.path.endsWith('/enabled'))?.body).toEqual({ enabled: false });
  });

  it('cria uma automação a partir dos eventos da aplicação', async () => {
    const server = fakeServer();
    renderStudio(server, { section: 'automations' });
    fireEvent.click(await screen.findByRole('button', { name: 'Nova automação' }));
    const form = screen.getByRole('form', { name: 'Nova automação' });
    fireEvent.change(within(form).getByLabelText('Nome'), { target: { value: 'Boas-vindas ao negócio' } });
    fireEvent.change(within(form).getByLabelText('O que fazer'), { target: { value: 'Anote no negócio de onde veio o cliente.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Criar automação' }));
    await waitFor(() => expect(server.settings().automations).toHaveLength(2));
    expect(server.settings().automations![1]).toEqual({
      id: 'boas-vindas-ao-negocio',
      event: 'card.created',
      instruction: 'Anote no negócio de onde veio o cliente.',
      enabled: true,
      description: 'Boas-vindas ao negócio',
    });
  });

  it('agenda: cria uma tarefa de dias úteis para um operador e mostra a próxima execução', async () => {
    const server = fakeServer();
    renderStudio(server, { section: 'automations' });
    fireEvent.click(await screen.findByRole('button', { name: 'Nova tarefa agendada' }));
    const form = screen.getByRole('form', { name: 'Nova tarefa agendada' });
    fireEvent.change(within(form).getByLabelText('Nome'), { target: { value: 'Chamados parados' } });
    await screen.findByText('Agenda'); expect(within(form).queryAllByRole('option', { name: /Cobrança|Dolfinho/ })).toHaveLength(0); // proposto e chefe não fazem tarefa da agenda
    fireEvent.change(within(form).getByLabelText('Horário'), { target: { value: '07:30' } });
    fireEvent.change(within(form).getByLabelText('O que fazer'), { target: { value: 'Liste os chamados sem resposta há 48h.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Criar agenda' }));
    await waitFor(() => expect(server.settings().schedules).toEqual([{ id: 'chamados-parados', cron: '30 7 * * 1-5', instruction: 'Liste os chamados sem resposta há 48h.', enabled: true, description: 'Chamados parados' }]));
    // As automações que já existiam continuam lá.
    expect(server.settings().automations).toHaveLength(1);
    expect(await screen.findByText(/Dias úteis às 7h30 · próxima:/)).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Editar' })[0]!);
    const edit = screen.getByRole('form', { name: 'Editar tarefa agendada' });
    expect((within(edit).getByLabelText('Horário') as HTMLInputElement).value).toBe('07:30');
    fireEvent.change(within(edit).getByLabelText('Quando'), { target: { value: 'weekly' } });
    fireEvent.change(within(edit).getByLabelText('Dia da semana'), { target: { value: '5' } });
    fireEvent.click(within(edit).getByRole('button', { name: 'Salvar agenda' }));
    await waitFor(() => expect(server.settings().schedules![0]!.cron).toBe('30 7 * * 5'));
    expect(describeCron('0 9 * * 0')).toBe('Todo domingo às 9h');
    expect(describeCron('0 */4 * * *')).toBe('A cada 4 horas');
    expect(describeCron('0 18 10 * *')).toBe('Todo dia 10 do mês às 18h');
    expect(describeCron('5 4 * 2 *')).toBe('Agenda personalizada (5 4 * 2 *)');
  });
  it('quadro: a tarefa que o operador devolveu aparece primeiro; passar para um operador manda só o que mudou', async () => {
    const server = fakeServer();
    renderStudio(server, { section: 'board' });
    const waiting = await screen.findByRole('heading', { name: 'Esperando uma pessoa (1)' });
    expect(waiting).toBeTruthy();
    expect(screen.getByText(/preciso de alguém para decidir/)).toBeTruthy();
    expect(screen.getByText('Parou em: E-mail enviado, sem resposta')).toBeTruthy();
    expect(screen.getByText('Atrasada')).toBeTruthy();
    expect(screen.getByText(/0 de 1 subtarefas concluídas/)).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Abrir' })[0]!);
    const form = screen.getByRole('form', { name: 'Editar tarefa' });
    expect(within(form).getByText(/O cliente pediu desconto/)).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('Situação'), { target: { value: 'open' } });
    fireEvent.change(within(form).getByLabelText(/Relato ou orientação/), { target: { value: 'Pode dar 5% de desconto.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(server.tasks().find((t) => t.id === 't2')).toMatchObject({ status: 'open', version: 5 }));
    const sent = server.calls.filter((c) => c.method === 'POST' && c.path === '/dolfinhos/board').at(-1)!.body as Record<string, unknown>;
    expect(sent).toMatchObject({ id: 't2', version: 4, status: 'open', note: 'Pode dar 5% de desconto.' });
    expect(sent).not.toHaveProperty('assignee');
    expect(await screen.findByText(/A próxima rodada começa em instantes/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Nova tarefa' }));
    const create = screen.getByRole('form', { name: 'Nova tarefa' });
    fireEvent.change(within(create).getByLabelText('Título'), { target: { value: 'Conferir notas fiscais' } });
    fireEvent.change(within(create).getByLabelText(/Parte de uma missão/), { target: { value: 't1' } });
    fireEvent.change(within(create).getByLabelText('Responsável'), { target: { value: 'user' } });
    fireEvent.change(within(create).getByLabelText('Quem'), { target: { value: 'bia@empresa.com' } });
    fireEvent.click(within(create).getByRole('button', { name: 'Salvar' }));
    await waitFor(() =>
      expect(server.tasks().find((t) => t.title === 'Conferir notas fiscais')).toMatchObject({ parentId: 't1', assignee: { type: 'user', id: 'bia@empresa.com' } }),
    );
  });
  it('quadro ao vivo: quando o servidor avisa que o quadro mudou, a tela recarrega sozinha', async () => {
    const server = fakeServer();
    renderStudio(server, { section: 'board' });
    await screen.findByRole('heading', { name: 'Esperando uma pessoa (1)' });
    await waitFor(() => expect(server.calls.some((c) => c.path === '/dolfinhos/stream')).toBe(true));
    server.addTask({ ...server.tasks()[1]!, id: 't9', title: 'Ligar para a Padaria Sol', version: 1 });
    server.push('approvals.changed'); // de outra tela: o quadro ignora
    server.push('board.changed');
    expect(await screen.findByRole('heading', { name: 'Esperando uma pessoa (2)' })).toBeTruthy();
    expect(server.calls.filter((c) => c.path === '/dolfinhos/board?status=all')).toHaveLength(2);
  });
});

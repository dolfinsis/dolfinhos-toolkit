import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DolfinhosStudio, StudioProvider, type ApprovalItem, type Settings } from '../src/index.js';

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
  let chosen: { provider: string; models: Record<string, string> } | null = null;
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
    if (path === '/capabilities') return json([{ name: 'cards_remove', title: 'Excluir negócio', description: '', kind: 'delete', risk: 'high', tags: [] }]);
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
    return json({ error: { message: 'não encontrado' } }, 404);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls, settings: () => settings };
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
    const rules = screen.getByRole('tab', { name: 'Regras' });
    expect(rules.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(rules);
    fireEvent.keyDown(rules, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Auditoria' }).getAttribute('aria-selected')).toBe('true');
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

  it('cria uma automação a partir dos eventos da aplicação', async () => {
    const server = fakeServer();
    renderStudio(server, { section: 'automations' });
    fireEvent.click(await screen.findByRole('button', { name: 'Nova automação' }));
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Boas-vindas ao negócio' } });
    fireEvent.change(screen.getByLabelText('O que fazer'), { target: { value: 'Anote no negócio de onde veio o cliente.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar automação' }));
    await waitFor(() => expect(server.settings().automations).toHaveLength(2));
    expect(server.settings().automations![1]).toEqual({
      id: 'boas-vindas-ao-negocio',
      event: 'card.created',
      instruction: 'Anote no negócio de onde veio o cliente.',
      enabled: true,
      description: 'Boas-vindas ao negócio',
    });
  });
});

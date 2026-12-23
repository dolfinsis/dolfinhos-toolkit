import type { DolfinhosEvent, SessionSnapshot } from '@dolfinhos/core/protocol';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
// @ts-expect-error sem @types/react-dom no repositório
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DolfinhosAssistant, DolfinhosProvider, type DolfinhosAssistantProps } from '../src/index.js';

beforeEach(() => {
  // Movimento reduzido: o palco pula os voos, e o jsdom não desenha nada mesmo.
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  vi.stubGlobal('DOMRect', class { constructor(public left = 0, public top = 0, public width = 0, public height = 0) {} right = 0; bottom = 0; });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const start: DolfinhosEvent[] = [{ type: 'run.started', sessionId: 's', runId: 'r' }, { type: 'agent.active', agentId: 'a', agentName: 'Harbor' }];
const usage = {} as Extract<DolfinhosEvent, { type: 'run.completed' }>['usage'];
const end = (status: 'completed' | 'awaiting_approval'): DolfinhosEvent => ({ type: 'run.completed', status, usage, durationMs: 1 });
const move = { agentId: 'a', toolCallId: 'c1', toolName: 'deals_move', title: 'Move deal', args: { id: 4 }, kind: 'update', target: 'deals:4' } as const;
const askMove: DolfinhosEvent = { type: 'tool.approval_required', executionId: 'e1', summary: 'Move "Northside"', ...move };

/** Cada POST devolve a próxima lista de eventos. */
function mount(replies: DolfinhosEvent[][], props: DolfinhosAssistantProps = {}, snapshot?: SessionSnapshot) {
  const posts: any[] = [];
  const fetchFake = (async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json(String(url).endsWith('/operators') ? [] : snapshot);
    posts.push(JSON.parse(String(init.body)));
    return new Response(replies.shift()!.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));
  }) as typeof fetch;
  render(
    <DolfinhosProvider endpoint="http://crm.test/dolfinhos" fetch={fetchFake} {...(snapshot ? { sessionId: 's' } : {})}>
      <DolfinhosAssistant locale="en-US" {...props} />
    </DolfinhosProvider>,
  );
  return posts;
}
const say = (text: string) => {
  fireEvent.change(screen.getByLabelText('Request to the assistant'), { target: { value: text } });
  fireEvent.click(screen.getByLabelText('Send'));
};

it('por padrão é um botão, que abre o campo e fecha ao enviar', async () => {
  const posts = mount([[...start, { type: 'text.delta', agentId: 'a', chunk: 'All **good**.' }, end('completed')]]);
  expect(screen.queryByLabelText('Request to the assistant')).toBeNull();
  fireEvent.click(screen.getByLabelText('Talk to the assistant'));
  expect(document.activeElement).toBe(screen.getByLabelText('Request to the assistant'));
  say('how is it going?');
  expect((await screen.findByText('good')).tagName).toBe('STRONG');
  expect(screen.getByRole('status').textContent).toBe('All good.');
  expect(screen.getByLabelText('Talk to the assistant')).toBeTruthy();
  expect(posts[0].message).toBe('how is it going?');
});

it.each(['bottom', 'top', 'sidebar'] as const)('em %s o campo já aparece aberto', (placement) => {
  mount([], { placement });
  expect(screen.getByLabelText('Request to the assistant')).toBeTruthy();
});

it('pede aprovação e só avisa que os dados mudaram depois do sim', async () => {
  const onDataChange = vi.fn();
  const posts = mount([[...start, askMove, end('awaiting_approval')], [...start, { type: 'tool.calling', ...move }, { type: 'tool.result', agentId: 'a', toolCallId: 'c1', toolName: 'deals_move', status: 'success', output: {} }, end('completed')]], { placement: 'bottom', onDataChange });
  say('move it');
  expect((await screen.findByRole('dialog', { hidden: true })).textContent).toContain('Move "Northside"');
  expect(onDataChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Go ahead'));
  await waitFor(() => expect(onDataChange).toHaveBeenCalledTimes(1));
  expect(posts[1].approval).toEqual({ executionId: 'e1', approved: true });
  expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
});

it('consulta não recarrega os dados', async () => {
  const onDataChange = vi.fn();
  const read = { ...move, toolName: 'deals_list', kind: 'read', target: 'deals' } as const;
  mount([[...start, { type: 'tool.calling', ...read }, { type: 'tool.result', agentId: 'a', toolCallId: 'c1', toolName: 'deals_list', status: 'success', output: [] }, { type: 'text.delta', agentId: 'a', chunk: 'Three deals.' }, end('completed')]], { placement: 'bottom', onDataChange });
  say('list');
  await screen.findByText('Three deals.');
  await new Promise((done) => setTimeout(done, 50));
  expect(onDataChange).not.toHaveBeenCalled();
});

it('aprovação que já estava aberta aparece ao carregar a página', async () => {
  const { kind: _k, target: _t, ...pendingApproval } = { executionId: 'e1', summary: 'Move "Northside"', ...move };
  mount([], {}, { sessionId: 's', messages: [], activeAgent: null, pendingApproval } as unknown as SessionSnapshot);
  expect((await screen.findByRole('dialog', { hidden: true })).textContent).toContain('Move "Northside"');
});

it('renderiza no servidor e não deixa nada na página ao sair', () => {
  expect(renderToString(<DolfinhosProvider endpoint="/dolfinhos"><DolfinhosAssistant /></DolfinhosProvider>)).toContain('Talk to the assistant');
  mount([]);
  expect(document.querySelectorAll('.dlf-stage')).toHaveLength(2);
  cleanup();
  expect(document.querySelectorAll('.dlf-stage')).toHaveLength(0);
});

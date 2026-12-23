import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import { createSSEParser, type DolfinhosEvent } from 'dolfinhos';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { afterEach, describe, expect, it } from 'vitest';
import { scriptedModel, type ScriptedStep } from '../../../packages/core/test/helpers.js';
import { AppModule } from '../src/app.module.js';
import { Crm } from '../src/crm.js';
import { dolfinhosConfig } from '../src/dolfinhos.config.js';

let app: INestApplication | undefined;
let base = '';
afterEach(() => app?.close());

/** Sobe o CRM de verdade, com um modelo que segue o roteiro. */
async function subir(roteiro: ScriptedStep[]) {
  const model = scriptedModel(roteiro);
  const config = dolfinhosConfig(model);
  config.worker = false;
  app = await NestFactory.create(AppModule.com(config), { logger: false });
  await app.listen(0, '127.0.0.1');
  base = config.apiUrl = await app.getUrl();
  return { model, crm: app.get(Crm) };
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

async function entrar(email: string) {
  const res = await post('/login', { email, senha: 'demo1234' });
  expect(res.status).toBe(201);
  return { authorization: `Bearer ${((await res.json()) as { token: string }).token}` };
}

async function conversar(auth: Record<string, string>, body: unknown) {
  const res = await post('/dolfinhos', body, auth);
  const events: DolfinhosEvent[] = [];
  const parser = createSSEParser((e) => events.push(e));
  parser.feed(await res.text());
  parser.end();
  const um = <T extends DolfinhosEvent['type']>(type: T) => events.find((e) => e.type === type) as Extract<DolfinhosEvent, { type: T }> | undefined;
  return { resultado: um('tool.result'), aprovacao: um('tool.approval_required'), sessionId: um('run.started')!.sessionId };
}

const criar = (valor: number): ScriptedStep => ({ toolCalls: [{ name: 'negocios_criar', input: { dados: { clienteId: 1, titulo: 'Batedeira', valor } } }] });
const fim = { text: 'Pronto.' };

describe('CRM de exemplo', () => {
  it('sem login não conversa, e senha errada não entra', async () => {
    await subir([]);
    expect((await post('/dolfinhos', { message: 'oi' })).status).toBe(401);
    expect((await post('/login', { email: 'ana@acme.test', senha: 'errada' })).status).toBe(401);
  });

  it('negócio pequeno é criado direto; acima de R$ 10 mil espera a aprovação', async () => {
    const { crm } = await subir([criar(900), fim, criar(50_000), fim]);
    const bia = await entrar('bia@acme.test');

    expect((await conversar(bia, { message: 'cria a batedeira de 900' })).resultado).toMatchObject({ status: 'success' });
    expect(crm.listarNegocios('acme')).toHaveLength(4);

    const pedido = await conversar(bia, { message: 'cria a batedeira de 50 mil' });
    expect(pedido.aprovacao?.summary).toContain('valor: 50000');
    expect(crm.listarNegocios('acme')).toHaveLength(4);

    const approval = { executionId: pedido.aprovacao!.executionId, approved: true };
    expect((await conversar(bia, { sessionId: pedido.sessionId, approval })).resultado).toMatchObject({ status: 'success' });
    expect(crm.listarNegocios('acme').at(-1)).toMatchObject({ titulo: 'Batedeira', valor: 50_000 });
  });

  it('mensagem para o cliente sempre pergunta, e recusar não envia', async () => {
    const { crm } = await subir([{ toolCalls: [{ name: 'clientes_mensagem', input: { id: 1, dados: { texto: 'Olá!' } } }] }, fim]);
    const ana = await entrar('ana@acme.test');
    const { aprovacao, sessionId } = await conversar(ana, { message: 'avisa a padaria' });
    expect(aprovacao?.summary).toContain('Padaria Sol');
    await conversar(ana, { sessionId, approval: { executionId: aprovacao!.executionId, approved: false } });
    expect(crm.enviadas).toEqual([]);
  });

  it('quem vende não vê a exclusão; quem administra vê, e ela pergunta', async () => {
    const { model, crm } = await subir([fim, { toolCalls: [{ name: 'negocios_excluir', input: { id: 2 } }] }]);
    await conversar(await entrar('bia@acme.test'), { message: 'oi' });
    expect(model.doStreamCalls[0]!.tools!.map((t) => t.name)).not.toContain('negocios_excluir');

    const { aprovacao } = await conversar(await entrar('ana@acme.test'), { message: 'exclui o elevador' });
    expect(aprovacao?.summary).toContain('Elevador automotivo');
    expect(crm.listarNegocios('acme')).toHaveLength(3);
  });

  it('uma empresa não alcança a outra, e a regra do negócio volta para a IA', async () => {
    await subir([{ toolCalls: [{ name: 'negocios_ver', input: { id: 4 } }] }, fim, { toolCalls: [{ name: 'negocios_mover', input: { id: 3, dados: { fase: 'novo' } } }] }, fim]);
    const ana = await entrar('ana@acme.test');
    expect((await conversar(ana, { message: 'mostra o negócio 4' })).resultado).toMatchObject({ status: 'error', output: { error: 'Negócio 4 não existe.' } });
    expect((await conversar(ana, { message: 'reabre a vitrine' })).resultado).toMatchObject({ status: 'error', output: { error: expect.stringContaining('já foi encerrado') } });
  });

  it('as regras respondem como em dolfinhos.rules.json', async () => {
    await subir([]);
    const esperado = JSON.parse(await readFile(new URL('../dolfinhos.rules.json', import.meta.url), 'utf8')) as Array<{ expect: string }>;
    const res = await post('/dolfinhos/rules/check', { cases: esperado.map(({ expect: _, ...caso }) => caso) }, await entrar('ana@acme.test'));
    const agora = (await res.json()) as Array<{ outcome: string }>;
    expect(esperado.map((caso, i) => ({ ...caso, expect: agora[i]!.outcome }))).toEqual(esperado);
  });

  it('a mesma Idempotency-Key não cria duas vezes', async () => {
    const { crm } = await subir([]);
    const headers = { ...(await entrar('ana@acme.test')), 'idempotency-key': 'k1' };
    const corpo = { clienteId: 1, titulo: 'Balcão', valor: 100 };
    const [a, b] = await Promise.all([post('/negocios', corpo, headers), post('/negocios', corpo, headers)]);
    expect(await a.json()).toEqual(await b.json());
    expect(crm.listarNegocios('acme')).toHaveLength(4);
  });
});

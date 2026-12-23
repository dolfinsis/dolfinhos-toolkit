// O mesmo teste em todas as aplicações NestJS: a IA (de mentira) pede para criar um pedido, a rota roda e o resultado volta.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { defineTool, openaiProvider, OperatorConflictError, toolJsonSchema, type LanguageModel } from 'dolfinhos';
import { defineDolfinhos, DolfinhosModule } from 'dolfinhos/nestjs';
import { Corpo, modeloDaApp, Pedido, pipes, z } from './app.js';

@Controller('pedidos')
class PedidosController {
  @Post()
  criar(@Corpo() dados: Pedido) {
    return { criado: dados };
  }
}

/** Fala como a OpenAI: chama a primeira ferramenta de criar e, com o resultado em mãos, responde com ele. */
async function iaDeMentira() {
  const pedidos: Array<{ tools?: Array<{ function: { name: string; parameters: any } }>; messages: Array<{ role: string; content: unknown }> }> = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const pedido = JSON.parse(body);
      pedidos.push(pedido);
      const last = pedido.messages.at(-1);
      const chamar = last.role !== 'tool';
      const name = pedido.tools?.find((t: any) => /criar/i.test(t.function.name))?.function.name;
      const delta = chamar
        ? { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name, arguments: '{"dados":{"titulo":"Forno","valor":5}}' } }] }
        : { content: `Resultado: ${JSON.stringify(last.content)}` };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: chamar ? 'tool_calls' : 'stop' }]) {
        res.write(`data: ${JSON.stringify({ id: '1', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, ...choice }] })}\n\n`);
      }
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { pedidos, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, fechar: () => server.close() };
}

export async function rodar() {
  // O zod da aplicação, na versão dela, serve para as ferramentas; o tipo da entrada chega certo.
  const tool = defineTool({ name: 'x', description: 'x', parameters: z.object({ nome: z.string() }), execute: async ({ nome }) => nome.toUpperCase() });
  assert.deepEqual((toolJsonSchema(tool.parameters) as any).properties, { nome: { type: 'string' } });

  const ia = await iaDeMentira();
  const modelos: Array<LanguageModel | null> = [openaiProvider({ baseURL: ia.url }).model('k', 'gpt-x'), modeloDaApp(ia.url)];
  for (const model of modelos) {
    if (!model) continue;
    ia.pedidos.length = 0;
    const config = defineDolfinhos({
      appName: 'Teste',
      model,
      capabilitiesFile: false,
      context: () => ({ actor: { type: 'user', id: 'ana', tenantId: 't', roles: ['ADMIN'] }, tenantId: 't', userId: 'ana' }),
      policies: [{ match: {}, mode: 'auto' }],
    });
    config.worker = false;
    @Module({ imports: [DolfinhosModule.forRoot(config)], controllers: [PedidosController] })
    class AppModule {}
    const app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(...pipes);
    await app.listen(0, '127.0.0.1');
    const url = (config.apiUrl = await app.getUrl());
    try {
      const res = await fetch(`${url}/dolfinhos`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"message":"cria um pedido"}' });
      const conversa = await res.text();
      assert.match(conversa, /Resultado:.*criado.*Forno/, `a conversa não chegou ao fim: ${conversa.slice(-500)}`);

      const visto = ia.pedidos[0]!.tools!.find((t) => /criar/i.test(t.function.name))!.function.parameters.properties.dados;
      assert.equal(visto.properties?.titulo?.type, 'string', `a IA não vê os campos do corpo: ${JSON.stringify(visto)}`);
      assert.equal(visto.properties?.valor?.type, 'number');
      assert.deepEqual([...visto.required].sort(), ['titulo', 'valor']);

      const studio = await fetch(`${url}/dolfinhos/studio`);
      assert.equal(studio.status, 200);
      assert.equal((await fetch(`${url}/dolfinhos/studio/assets/studio.js`)).status, 200);
    } finally {
      await app.close();
    }
  }
  ia.fechar();

  // Uma cópia só, por import ou por require: senão o instanceof da aplicação falha.
  const { createRequire } = await import('node:module');
  const porRequire = createRequire(`${process.cwd()}/package.json`)('dolfinhos') as { OperatorConflictError: unknown };
  assert.equal(porRequire.OperatorConflictError, OperatorConflictError);
}

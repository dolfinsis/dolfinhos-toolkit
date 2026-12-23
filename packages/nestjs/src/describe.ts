import { modelInputSchema } from '@dolfinhos/core';
import { asSchema, generateText, type LanguageModel } from 'ai';
import { z } from 'zod';
import type { CapabilityOverride, DiscoveredCapability } from './capabilities.js';

const entrySchema = z.object({
  name: z.string(),
  title: z.string().min(1).max(80),
  description: z.string().min(1).max(400),
  kind: z.enum(['read', 'create', 'update', 'delete', 'action', 'send']),
  risk: z.enum(['low', 'medium', 'high']),
  entity: z.string().max(40).optional(),
});

/**
 * Pede ao modelo títulos e descrições legíveis para as capacidades
 * descobertas, no idioma da aplicação. Roda em lotes e devolve só o que
 * conseguiu validar; o resultado vai para o arquivo revisado pelo time.
 */
export async function describeCapabilities(
  capabilities: DiscoveredCapability[],
  model: LanguageModel,
  options: { language?: string; context?: string; batchSize?: number } = {},
): Promise<Record<string, CapabilityOverride>> {
  const language = options.language ?? 'português do Brasil';
  const out: Record<string, CapabilityOverride> = {};
  const batchSize = options.batchSize ?? 15;

  for (let i = 0; i < capabilities.length; i += batchSize) {
    const batch = await Promise.all(
      capabilities.slice(i, i + batchSize).map(async ({ name, route, tool }) => ({
        name,
        http: `${route.method} ${route.path}`,
        handler: `${route.controller}.${route.handler}`,
        currentKind: tool.kind,
        input: await asSchema(modelInputSchema(tool.parameters)).jsonSchema,
      })),
    );
    const { text } = await generateText({
      model,
      system:
        `Você documenta as ações de uma aplicação web para um assistente de IA que vai usá-las em nome do usuário. ` +
        `Escreva em ${language}, com o vocabulário do usuário final (não do programador).` +
        (options.context ? `\nSobre a aplicação: ${options.context}` : ''),
      prompt:
        'Para cada rota abaixo, devolva um objeto com: name (igual ao recebido), title (até 5 palavras, verbo no infinitivo: "Mover negócio"), ' +
        'description (uma ou duas frases: o que faz e quando usar; cite efeitos colaterais importantes), ' +
        'kind (read: só consulta; create; update; delete; action: executa algo sobre um registro existente; send: envia mensagem ou e-mail para alguém de fora), ' +
        'risk (low: consulta ou ajuste trivial; medium: altera dados; high: exclui, envia para clientes ou mexe em configuração/permissões) ' +
        'e entity (a coisa afetada, no singular, em uma palavra).\n' +
        'Responda SOMENTE com um array JSON, sem texto em volta.\n\n' +
        JSON.stringify(batch, null, 1),
    });
    const json = text.slice(text.indexOf('['), text.lastIndexOf(']') + 1);
    let items: unknown[] = [];
    try {
      items = JSON.parse(json) as unknown[];
    } catch {
      continue; // lote ilegível: essas ficam sem descrição, e o próximo `generate` tenta de novo
    }
    for (const item of items) {
      const parsed = entrySchema.safeParse(item);
      if (!parsed.success || !batch.some((b) => b.name === parsed.data.name)) continue;
      const { name, ...entry } = parsed.data;
      out[name] = { ...entry, reviewed: false };
    }
  }
  return out;
}

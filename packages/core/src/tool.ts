import * as zod from 'zod';
import { jsonSchema, type FlexibleSchema } from 'ai';
import type { z } from 'zod';
import type { CatalogEntry } from './orchestrator.js';
import type { Actor, Channel } from './policy.js';

/**
 * Contexto seguro de execução, montado pelo servidor depois de validar a
 * sessão. Nunca vem do frontend.
 */
export interface ServerContext {
  tenantId?: string;
  userId?: string;
  permissions?: string[];
  /** Quem pede (usuário ou serviço). As políticas leem papel e tipo daqui. */
  actor?: Actor;
  /** Onde a conversa acontece ('app', 'bot', 'task'...). */
  channel?: Channel;
  [key: string]: unknown;
}

/** Dados de tela enviados pelo frontend. Informativos, não confiáveis. */
export type ScreenContext = Record<string, unknown>;

export interface ToolCallMeta {
  agentId: string;
  /** Operador que está rodando (quando o agente é um operador cadastrado). */
  operatorId?: string;
  toolCallId: string;
  screen: ScreenContext;
  abortSignal?: AbortSignal;
  /** Capacidades que este contexto pode usar (as que a política não nega). */
  catalog?: () => Promise<CatalogEntry[]>;
}

/** Natureza da ação, usada pelas políticas (ex.: "toda exclusão pergunta"). */
export type CapabilityKind = 'read' | 'create' | 'update' | 'delete' | 'action' | 'send';
export type RiskLevel = 'low' | 'medium' | 'high';

/** Metadados que as políticas leem. */
export interface CapabilityMeta {
  /** `read` não muda nada; `send` fala com alguém de fora (cliente, e-mail). Padrão: `action`. */
  kind?: CapabilityKind;
  /** Padrão: `low` para leitura, `high` para exclusão, `medium` para o resto. */
  risk?: RiskLevel;
  /** Agrupamentos livres (módulo, área): usados por políticas e para montar agentes. */
  tags?: string[];
  /**
   * Ferramenta interna do toolkit (orquestração): as regras de política não a
   * escondem nem negam; só o próprio `requiresApproval` vale.
   */
  internal?: boolean;
  /** Entidade principal afetada ("card", "contact"). */
  entity?: string;
}

export interface ToolDefinition<TParams extends z.ZodType, TOutput, TCtx extends object> extends CapabilityMeta {
  /** Nome exposto ao modelo: letras, números, `_` e `-`. */
  name: string;
  /** Nome curto para a interface ("Mover negócio"). Vai nos eventos e no histórico. */
  title?: string;
  description: string;
  parameters: TParams;
  /**
   * Pausa a execução e pede confirmação do usuário antes de rodar.
   * Aceita uma função para decidir caso a caso (ex.: valor acima de um limite).
   */
  requiresApproval?: boolean | ((input: z.infer<TParams>, ctx: TCtx) => boolean | Promise<boolean>);
  /**
   * Frase que o usuário lê no card de aprovação (ex.: "Mover #7 de Proposta
   * para Fechamento"). Roda no servidor, então pode consultar nomes no banco.
   */
  approvalSummary?: (input: z.infer<TParams>, ctx: TCtx) => string | Promise<string>;
  /** Se retornar false, a tool nem é exposta ao modelo nesta requisição. */
  canExecute?(ctx: TCtx): boolean | Promise<boolean>;
  execute(input: z.infer<TParams>, ctx: TCtx, meta: ToolCallMeta): TOutput | Promise<TOutput>;
}

export interface DolfinhosTool<TCtx extends object = ServerContext> extends CapabilityMeta {
  readonly type: 'dolfinhos.tool';
  name: string;
  title?: string;
  description: string;
  parameters: z.ZodType;
  requiresApproval?: boolean | ((input: any, ctx: TCtx) => boolean | Promise<boolean>);
  approvalSummary?: (input: any, ctx: TCtx) => string | Promise<string>;
  canExecute?(ctx: TCtx): boolean | Promise<boolean>;
  execute(input: any, ctx: TCtx, meta: ToolCallMeta): unknown;
}

const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

export function defineTool<TParams extends z.ZodType, TOutput, TCtx extends object = ServerContext>(
  definition: ToolDefinition<TParams, TOutput, TCtx>,
): DolfinhosTool<TCtx> {
  if (!TOOL_NAME.test(definition.name)) {
    throw new Error(
      `Nome de tool inválido: "${definition.name}". Use até 64 caracteres entre letras, números, "_" e "-".`,
    );
  }
  if (definition.name.startsWith(HANDOFF_PREFIX)) {
    throw new Error(`O prefixo "${HANDOFF_PREFIX}" é reservado para handoffs (tool "${definition.name}").`);
  }
  return { type: 'dolfinhos.tool', ...definition };
}

export const HANDOFF_PREFIX = 'transfer_to_';

const toJSONSchema = (zod as { toJSONSchema?: (schema: unknown, options: object) => object }).toJSONSchema;

/**
 * JSON Schema (draft-7) da *entrada* de uma tool Zod, sempre no formato de
 * objeto aceito por clientes MCP (`{ type: 'object', properties: ... }`).
 */
export function toolJsonSchema(schema: z.ZodType): Record<string, unknown> {
  if (toJSONSchema) {
    try {
      const generated = toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'draft-7' }) as Record<string, unknown>;
      if (generated && typeof generated === 'object' && generated.type === 'object') {
        const { $schema: _s, ...rest } = generated;
        return { properties: {}, ...rest };
      }
      if (generated && typeof generated === 'object') {
        const { $schema: _s, ...rest } = generated;
        return { type: 'object', properties: {}, ...rest };
      }
    } catch {
      // cai no fallback seguro abaixo
    }
  }
  return { type: 'object', properties: {} };
}

/**
 * Schema que o modelo vê: o JSON Schema da *entrada* do Zod. Assim schemas
 * reaproveitados da aplicação, com `z.coerce.date()` e transformações, também
 * funcionam. A validação de verdade continua com o schema Zod completo.
 */
export function modelInputSchema(schema: z.ZodType): FlexibleSchema<unknown> {
  if (!toJSONSchema) return schema as FlexibleSchema<unknown>; // zod 3: o AI SDK converte sozinho
  try {
    return jsonSchema(toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'draft-7' }) as Parameters<typeof jsonSchema>[0]);
  } catch {
    return schema as FlexibleSchema<unknown>;
  }
}

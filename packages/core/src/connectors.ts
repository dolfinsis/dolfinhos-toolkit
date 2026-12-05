import type { CredentialStore } from './credentials.js';
import type { DolfinhosTool, ServerContext } from './tool.js';

/**
 * Conectores que cada empresa liga sozinha no Studio (WhatsApp, e-mail,
 * busca na internet…): escolhe, cola a credencial, testa e liga. Os dados
 * ficam no cofre de credenciais (criptografados) e as ações do conector só
 * aparecem para os operadores da empresa que o ligou.
 */
export interface ConnectorField {
  name: string;
  label: string;
  /** Segredo (token, senha): a tela mostra só o final, e em branco mantém o que já está salvo. */
  secret?: boolean;
  optional?: boolean;
  placeholder?: string;
  /** Onde a pessoa acha este dado. */
  help?: string;
  /** Escolha fechada (vira uma lista na tela). */
  options?: Array<{ value: string; label: string }>;
}

export type ConnectorValues = Record<string, string>;

/** Mensagem que chegou por um conector, igual para qualquer canal. */
export interface InboundMessage {
  /** Id da mensagem no provedor (evita responder duas vezes à mesma entrega). */
  id: string;
  /** Quem mandou: telefone com DDI ou e-mail. A resposta volta para cá. */
  from: string;
  contactName?: string;
  text: string;
  /** O que a resposta precisa (ex.: assunto e Message-ID do e-mail). */
  meta?: Record<string, string>;
}

/** Pedido de webhook como chegou (corpo cru para conferir assinatura). */
export interface InboundRequest {
  method: string;
  query: Record<string, string | string[] | undefined>;
  headers: Record<string, string | string[] | undefined>;
  rawBody?: string | Buffer;
  body: unknown;
}

/**
 * Receber mensagens por um conector: cada uma vira uma conversa com o bot e a
 * resposta volta pelo mesmo canal (também depois de uma aprovação na caixa).
 */
export interface ConnectorInbound {
  /** Canal que aparece na conversa e na caixa de aprovações (ex.: `whatsapp`, `email`). */
  channel: string;
  /** Valores que o servidor gera ao salvar e a pessoa copia para o provedor (ex.: token de verificação). */
  generated?: string[];
  /** Recebe com estes dados? (ex.: sem o segredo do app, o conector só envia). Padrão: sim. */
  active?(values: ConnectorValues): boolean;
  /** Uma conversa por contato (padrão, o bot lembra o que já foi dito) ou uma por mensagem (e-mail, cada um no seu fio). */
  conversation?: 'contact' | 'message';
  /** O que a pessoa copia para o provedor. Em `value`, `{url}` vira o endereço do webhook. */
  steps(values: ConnectorValues): Array<{ label: string; value: string }>;
  /** Webhook: confere a origem e devolve a resposta HTTP e as mensagens. */
  webhook?(request: InboundRequest, values: ConnectorValues): { status: number; body?: string; messages: InboundMessage[] };
  /** Caixa lida a cada minuto pela fila (ex.: IMAP). Marque como lidas o que devolver. */
  poll?(values: ConnectorValues): Promise<InboundMessage[]>;
  reply(values: ConnectorValues, message: InboundMessage, text: string): Promise<void>;
}

export interface ConnectorDefinition<TCtx extends object = ServerContext> {
  /** Letras minúsculas, números e "-" (ex.: `whatsapp-cloud`). */
  id: string;
  label: string;
  description: string;
  /** Passo a passo do provedor para conseguir os dados. */
  helpUrl?: string;
  fields: ConnectorField[];
  /** Testa os dados de verdade no provedor: `true` ou a mensagem para a pessoa. */
  test(values: ConnectorValues): Promise<true | string>;
  /** As ações. `values(ctx)` devolve os dados da empresa de quem pede (só é chamado com o conector ligado). */
  tools(values: (ctx: TCtx) => Promise<ConnectorValues>): DolfinhosTool<TCtx>[];
  /** Também recebe mensagens (WhatsApp, e-mail). */
  inbound?: ConnectorInbound;
}

/** O que fica salvo por empresa. */
export interface ConnectorSetup {
  enabled: boolean;
  values: ConnectorValues;
}

const CONNECTOR_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function defineConnector<TCtx extends object = ServerContext>(definition: ConnectorDefinition<TCtx>): ConnectorDefinition<TCtx> {
  if (!CONNECTOR_ID.test(definition.id)) throw new Error(`Id de conector inválido: "${definition.id}". Use letras minúsculas, números e "-".`);
  const names = definition.fields.map((f) => f.name);
  if (new Set(names).size !== names.length) throw new Error(`O conector "${definition.id}" repete o nome de um campo.`);
  const inbound = definition.inbound;
  if (inbound && !inbound.webhook === !inbound.poll) throw new Error(`O conector "${definition.id}" recebe por webhook ou por leitura (poll), um dos dois.`);
  return definition;
}

/** Nome do conector no cofre de credenciais. */
export const connectorKey = (id: string) => `conector:${id}`;

export async function readConnector(store: CredentialStore, tenantId: string | null, id: string): Promise<ConnectorSetup | null> {
  const raw = await store.get(tenantId, connectorKey(id));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ConnectorSetup;
    return { enabled: parsed.enabled === true, values: parsed.values ?? {} };
  } catch {
    return null;
  }
}

export class ConnectorOffError extends Error {
  constructor(label: string) {
    super(`O conector ${label} não está ligado para esta empresa. Peça para quem administra ligar no Studio.`);
    this.name = 'ConnectorOffError';
  }
}

const tenantOf = (ctx: object) => {
  const id = (ctx as ServerContext).tenantId;
  return typeof id === 'string' ? id : null;
};

/**
 * As ações de todos os conectores, para o `createOrchestrator`. Cada uma só é
 * oferecida ao modelo quando a empresa de quem pede ligou o conector.
 */
export function connectorTools<TCtx extends object = ServerContext>(definitions: ConnectorDefinition<TCtx>[], store: CredentialStore): DolfinhosTool<TCtx>[] {
  return definitions.flatMap((definition) => {
    const values = async (ctx: TCtx) => {
      const setup = await readConnector(store, tenantOf(ctx), definition.id);
      if (!setup?.enabled) throw new ConnectorOffError(definition.label);
      return setup.values;
    };
    return definition.tools(values).map((tool) => ({
      ...tool,
      async canExecute(ctx: TCtx) {
        if (!(await readConnector(store, tenantOf(ctx), definition.id))?.enabled) return false;
        return tool.canExecute ? tool.canExecute(ctx) : true;
      },
    }));
  });
}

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

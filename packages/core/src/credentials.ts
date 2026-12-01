/**
 * Chaves de API por empresa (BYOK): cada empresa cadastra a própria chave do
 * provedor de IA e paga o próprio uso. As chaves só saem do armazenamento
 * para o servidor usar; telas e rotas veem apenas o final delas.
 */
export interface CredentialInfo {
  /** Nome do provedor (ex.: `deepseek`). */
  name: string;
  /** Os últimos caracteres, para a pessoa reconhecer qual chave está salva. */
  last4: string;
  updatedAt: string;
  updatedBy?: string;
}

export interface CredentialStore {
  /** A chave em claro, para uso no servidor. `null` se a empresa não cadastrou. */
  get(tenantId: string | null, name: string): Promise<string | null>;
  set(tenantId: string | null, name: string, value: string, updatedBy?: string): Promise<CredentialInfo>;
  remove(tenantId: string | null, name: string): Promise<void>;
  /** O que está cadastrado, sem as chaves. */
  list(tenantId: string | null): Promise<CredentialInfo[]>;
}

/** Final da chave para mostrar (nunca a chave inteira). */
export const last4 = (value: string) => value.slice(-4);

/** Formato aceito para uma chave de API: caracteres visíveis, sem espaço, de 8 a 500. */
export const API_KEY_PATTERN = /^[\x21-\x7e]{8,500}$/;

/**
 * Esconde o que parece chave de API num texto que vai para a pessoa ou para o
 * log (ex.: a mensagem de erro de um provedor que repetiu o cabeçalho).
 */
export function redactSecrets(text: string) {
  return text
    .replace(/(Bearer|Basic)\s+[^\s"',]+/gi, '$1 [chave oculta]')
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '$1-[chave oculta]')
    .replace(/\b(api[-_]?key|token)(["']?\s*[:=]\s*["']?)[^\s"',]{8,}/gi, '$1$2[chave oculta]');
}

/** Armazenamento em memória (testes e protótipos). Não criptografa: não use em produção. */
export function createInMemoryCredentialStore(): CredentialStore {
  const items = new Map<string, { value: string; info: CredentialInfo }>();
  const key = (tenantId: string | null, name: string) => `${tenantId ?? ''}\u0000${name}`;
  return {
    async get(tenantId, name) {
      return items.get(key(tenantId, name))?.value ?? null;
    },
    async set(tenantId, name, value, updatedBy) {
      const info: CredentialInfo = { name, last4: last4(value), updatedAt: new Date().toISOString(), ...(updatedBy ? { updatedBy } : {}) };
      items.set(key(tenantId, name), { value, info });
      return { ...info };
    },
    async remove(tenantId, name) {
      items.delete(key(tenantId, name));
    },
    async list(tenantId) {
      return [...items.entries()].filter(([k]) => k.startsWith(`${tenantId ?? ''}\u0000`)).map(([, v]) => ({ ...v.info }));
    },
  };
}

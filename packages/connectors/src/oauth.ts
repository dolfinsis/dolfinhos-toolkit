import { createHash, randomBytes } from 'node:crypto';
import { redactSecrets, type CredentialStore } from '@dolfinhos/core';

export interface OAuth2Config {
  /** Nome da conexão no cofre (ex.: `google`). O token fica em `oauth:<nome>`. */
  name: string;
  /** Cofre de credenciais criptografado (o mesmo das chaves de API). */
  store: CredentialStore;
  authorizeUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  /** Endereço de volta cadastrado no provedor (a rota da sua aplicação que chama `finish`). */
  redirectUri: string;
  scopes: string[];
  /** Parâmetros extras do pedido de autorização (ex.: `{ access_type: 'offline', prompt: 'consent' }`). */
  extraAuthorizeParams?: Record<string, string>;
  /** Renova o token quando faltar menos que isto para vencer. Padrão: 60 s. */
  refreshMarginMs?: number;
  fetch?: typeof fetch;
}

interface StoredToken {
  access_token: string;
  refresh_token?: string;
  /** Epoch em ms. */
  expires_at?: number;
  scope?: string;
}

export class OAuthNotConnectedError extends Error {
  constructor(name: string) {
    super(`A empresa ainda não conectou a conta ${name}. Peça para alguém que administra conectar em Configurações.`);
    this.name = 'OAuthNotConnectedError';
  }
}

const base64url = (buffer: Buffer) => buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * Conexão OAuth2 por empresa (Google, Microsoft, ferramentas comerciais):
 * o consentimento acontece uma vez, o token fica no cofre criptografado e é
 * renovado sozinho antes de vencer. Usa PKCE em todo pedido.
 */
export function createOAuth2(config: OAuth2Config) {
  const f = config.fetch ?? fetch;
  const key = `oauth:${config.name}`;
  const margin = config.refreshMarginMs ?? 60_000;
  // Uma renovação por empresa de cada vez: pedidos simultâneos esperam a mesma.
  const refreshing = new Map<string, Promise<StoredToken>>();

  const read = async (tenantId: string | null): Promise<StoredToken | null> => {
    const raw = await config.store.get(tenantId, key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredToken;
    } catch {
      return null;
    }
  };

  const requestToken = async (params: Record<string, string>) => {
    const body = new URLSearchParams({ client_id: config.clientId, ...(config.clientSecret ? { client_secret: config.clientSecret } : {}), ...params });
    const res = await f(config.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (!res.ok || !data.access_token) throw new Error(redactSecrets(`O provedor recusou o token (${res.status}): ${data.error_description ?? data.error ?? 'sem detalhes'}`));
    return data;
  };

  const save = async (tenantId: string | null, data: Record<string, any>, previous?: StoredToken | null, updatedBy?: string) => {
    const token: StoredToken = {
      access_token: data.access_token,
      // Alguns provedores só mandam o refresh token na primeira vez.
      ...((data.refresh_token ?? previous?.refresh_token) ? { refresh_token: data.refresh_token ?? previous?.refresh_token } : {}),
      ...(data.expires_in ? { expires_at: Date.now() + Number(data.expires_in) * 1000 } : {}),
      ...((data.scope ?? previous?.scope) ? { scope: data.scope ?? previous?.scope } : {}),
    };
    await config.store.set(tenantId, key, JSON.stringify(token), updatedBy);
    return token;
  };

  return {
    name: config.name,

    /**
     * Começa a conexão: mande a pessoa para `url`. Guarde `state` e
     * `codeVerifier` na sessão dela (cookie assinado) até a volta.
     */
    start() {
      const state = base64url(randomBytes(24));
      const codeVerifier = base64url(randomBytes(48));
      const challenge = base64url(createHash('sha256').update(codeVerifier).digest());
      const params = new URLSearchParams({
        response_type: 'code',
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        scope: config.scopes.join(' '),
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        ...config.extraAuthorizeParams,
      });
      return { url: `${config.authorizeUrl}?${params}`, state, codeVerifier };
    },

    /** Volta do provedor: confere o `state` e troca o código pelo token, guardado no cofre da empresa. */
    async finish(args: { tenantId: string | null; code: string; state: string; expectedState: string; codeVerifier: string; updatedBy?: string }) {
      const a = Buffer.from(args.state);
      const b = Buffer.from(args.expectedState);
      if (!args.expectedState || a.length !== b.length || !a.equals(b)) throw new Error('A conexão expirou ou não começou aqui. Tente conectar de novo.');
      const data = await requestToken({ grant_type: 'authorization_code', code: args.code, redirect_uri: config.redirectUri, code_verifier: args.codeVerifier });
      const token = await save(args.tenantId, data, null, args.updatedBy);
      return { connected: true as const, scope: token.scope };
    },

    /** Token válido da empresa, renovado se estiver para vencer. */
    async accessToken(tenantId: string | null): Promise<string> {
      const token = await read(tenantId);
      if (!token) throw new OAuthNotConnectedError(config.name);
      if (!token.expires_at || token.expires_at - margin > Date.now()) return token.access_token;
      if (!token.refresh_token) throw new OAuthNotConnectedError(config.name);
      const id = tenantId ?? '';
      let pending = refreshing.get(id);
      if (!pending) {
        pending = requestToken({ grant_type: 'refresh_token', refresh_token: token.refresh_token })
          .then((data) => save(tenantId, data, token))
          .finally(() => refreshing.delete(id));
        refreshing.set(id, pending);
      }
      return (await pending).access_token;
    },

    /** Cabeçalho pronto para `openApiTools({ headers })` ou `mcpTools({ headersFor })`. */
    async headers(tenantId: string | null) {
      return { authorization: `Bearer ${await this.accessToken(tenantId)}` };
    },

    async connected(tenantId: string | null) {
      return !!(await read(tenantId));
    },

    async disconnect(tenantId: string | null) {
      await config.store.remove(tenantId, key);
    },
  };
}

export type OAuth2Connection = ReturnType<typeof createOAuth2>;

type PresetOptions = Omit<OAuth2Config, 'authorizeUrl' | 'tokenUrl' | 'name'> & { name?: string };

/** Google (Gmail, Tag Manager, Agenda…). Pede acesso offline para receber o refresh token. */
export function googleOAuth(options: PresetOptions) {
  return createOAuth2({
    name: 'google',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    ...options,
    extraAuthorizeParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', ...options.extraAuthorizeParams },
  });
}

/** Microsoft 365 (Outlook, Graph). `tenant`: o diretório (padrão: `common`). */
export function microsoftOAuth(options: PresetOptions & { tenant?: string }) {
  const { tenant = 'common', ...rest } = options;
  return createOAuth2({
    name: 'microsoft',
    authorizeUrl: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`,
    tokenUrl: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    ...rest,
    // Sem `offline_access` a Microsoft não devolve refresh token.
    scopes: [...new Set([...rest.scopes, 'offline_access'])],
  });
}

import { createInMemoryCredentialStore } from '@dolfinhos/core';
import { describe, expect, it } from 'vitest';
import { createOAuth2, googleOAuth, microsoftOAuth, OAuthNotConnectedError } from '../src/index.js';

const tokenServer = () => {
  const requests: URLSearchParams[] = [];
  let n = 0;
  const fetch = (async (_url: string, init: RequestInit) => {
    const body = new URLSearchParams(String(init.body));
    requests.push(body);
    await new Promise((r) => setTimeout(r, 5));
    if (body.get('refresh_token') === 'revogado') return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    n++;
    const first = body.get('grant_type') === 'authorization_code';
    return new Response(JSON.stringify({ access_token: `acesso-${n}`, expires_in: 3600, ...(first ? { refresh_token: 'renova', scope: 'email' } : {}) }), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { requests, fetch };
};

const setup = () => {
  const store = createInMemoryCredentialStore();
  const server = tokenServer();
  const oauth = createOAuth2({ name: 'erp', store, fetch: server.fetch, authorizeUrl: 'https://auth.erp.test/authorize', tokenUrl: 'https://auth.erp.test/token', clientId: 'cli', clientSecret: 'seg', redirectUri: 'https://app.test/volta', scopes: ['ler', 'pagar'] });
  return { store, server, oauth };
};

describe('OAuth2 por empresa', () => {
  it('conecta com PKCE e state, e guarda o token no cofre da empresa', async () => {
    const { store, server, oauth } = setup();
    const { url, state, codeVerifier } = oauth.start();
    const params = new URL(url).searchParams;
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('state')).toBe(state);
    expect(params.get('scope')).toBe('ler pagar');
    await expect(oauth.finish({ tenantId: 't1', code: 'c', state: 'outro', expectedState: state, codeVerifier })).rejects.toThrow(/expirou/);
    await oauth.finish({ tenantId: 't1', code: 'c', state, expectedState: state, codeVerifier, updatedBy: 'ana' });
    expect(server.requests.at(-1)!.get('code_verifier')).toBe(codeVerifier);
    expect(await oauth.accessToken('t1')).toBe('acesso-1');
    expect(await oauth.headers('t1')).toEqual({ authorization: 'Bearer acesso-1' });
    expect((await store.list('t1'))[0]).toMatchObject({ name: 'oauth:erp', updatedBy: 'ana' });
    await expect(oauth.accessToken('t2')).rejects.toBeInstanceOf(OAuthNotConnectedError);
  });

  it('renova antes de vencer, uma vez só para pedidos simultâneos, e mantém o refresh token', async () => {
    const { store, server, oauth } = setup();
    await store.set('t1', 'oauth:erp', JSON.stringify({ access_token: 'velho', refresh_token: 'renova', expires_at: Date.now() + 10_000 }));
    const tokens = await Promise.all([oauth.accessToken('t1'), oauth.accessToken('t1'), oauth.accessToken('t1')]);
    expect(new Set(tokens)).toEqual(new Set(['acesso-1']));
    expect(server.requests.filter((r) => r.get('grant_type') === 'refresh_token')).toHaveLength(1);
    expect(JSON.parse((await store.get('t1', 'oauth:erp'))!)).toMatchObject({ access_token: 'acesso-1', refresh_token: 'renova' });
  });

  it('refresh token revogado vira erro claro; desconectar apaga', async () => {
    const { store, oauth } = setup();
    await store.set('t1', 'oauth:erp', JSON.stringify({ access_token: 'velho', refresh_token: 'revogado', expires_at: 1 }));
    await expect(oauth.accessToken('t1')).rejects.toThrow(/recusou/);
    await oauth.disconnect('t1');
    expect(await oauth.connected('t1')).toBe(false);
  });

  it('Google pede acesso offline; Microsoft inclui offline_access', () => {
    const store = createInMemoryCredentialStore();
    const g = new URL(googleOAuth({ store, clientId: 'c', redirectUri: 'https://a.test/v', scopes: ['https://www.googleapis.com/auth/tagmanager.readonly'] }).start().url);
    expect(g.searchParams.get('access_type')).toBe('offline');
    const m = new URL(microsoftOAuth({ store, clientId: 'c', redirectUri: 'https://a.test/v', scopes: ['Mail.Read'] }).start().url);
    expect(m.pathname).toBe('/common/oauth2/v2.0/authorize');
    expect(m.searchParams.get('scope')).toBe('Mail.Read offline_access');
  });
});

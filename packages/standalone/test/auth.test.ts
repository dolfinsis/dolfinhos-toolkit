import { createHmac, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAuthenticator, identityFrom, verifyJwt } from '../src/index.js';

const SECRET = 'um-segredo-de-teste-com-mais-de-32-caracteres';
const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);

function hs(payload: Record<string, unknown>, alg = 'HS256', secret = SECRET) {
  const head = `${enc({ alg, typ: 'JWT' })}.${enc(payload)}`;
  const hash = { HS256: 'sha256', HS384: 'sha384', HS512: 'sha512' }[alg] ?? 'sha256';
  return `${head}.${createHmac(hash, secret).update(head).digest('base64url')}`;
}

function signed(payload: Record<string, unknown>, key: KeyObject, alg: 'RS256' | 'ES256', kid: string) {
  const head = `${enc({ alg, kid })}.${enc(payload)}`;
  const sig = sign('sha256', Buffer.from(head), alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key);
  return `${head}.${sig.toString('base64url')}`;
}

const headers = (token: string) => ({ authorization: `Bearer ${token}` });

describe('identificação por JWT', () => {
  const claims = { sub: 'ana', tenant_id: 'loja-1', roles: ['ADMIN'], exp: now() + 300 };

  it('com segredo compartilhado: aceita o token certo e recusa vencido, adulterado, sem validade e "none"', async () => {
    const auth = createAuthenticator({ kind: 'jwt', secret: SECRET });
    expect(await auth(headers(hs(claims)))).toEqual({ userId: 'ana', tenantId: 'loja-1', roles: ['ADMIN'] });
    expect(await auth(headers(hs({ ...claims, exp: now() - 120 })))).toBeNull();
    expect(await auth(headers(hs({ sub: 'ana' })))).toBeNull();
    expect(await auth(headers(hs(claims, 'HS256', 'outro-segredo-com-mais-de-32-caracteres!!')))).toBeNull();
    const [h, , s] = hs(claims).split('.');
    expect(await auth(headers(`${h}.${enc({ ...claims, roles: ['ADMIN', 'DONO'] })}.${s}`))).toBeNull();
    expect(await auth(headers(`${enc({ alg: 'none' })}.${enc(claims)}.`))).toBeNull();
    expect(await auth({})).toBeNull();
    expect(await auth({ authorization: 'Basic abc' })).toBeNull();
  });

  it('confere emissor e público quando configurados', async () => {
    const auth = createAuthenticator({ kind: 'jwt', secret: SECRET, issuer: 'https://login.loja', audience: 'dolfinhos' });
    expect(await auth(headers(hs({ ...claims, iss: 'https://login.loja', aud: ['outro', 'dolfinhos'] })))).not.toBeNull();
    expect(await auth(headers(hs({ ...claims, iss: 'https://login.loja', aud: 'outro' })))).toBeNull();
    expect(await auth(headers(hs({ ...claims, iss: 'https://falso', aud: 'dolfinhos' })))).toBeNull();
  });

  it('com JWKS: RS256 e ES256 pelo kid, busca de novo quando a chave gira, e nunca aceita HMAC com a chave pública', async () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    let keys = [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'r1', alg: 'RS256' }];
    const fetchImpl = vi.fn(async () => Response.json({ keys })) as unknown as typeof fetch;
    const auth = createAuthenticator({ kind: 'jwt', jwksUrl: 'https://login.loja/jwks', claims: { tenant: 'org.id', roles: 'realm_access.roles' } }, fetchImpl);
    const keycloak = { sub: 'bia', org: { id: 7 }, realm_access: { roles: 'AGENT VIEWER' }, exp: now() + 300 };

    expect(await auth(headers(signed(keycloak, rsa.privateKey, 'RS256', 'r1')))).toEqual({ userId: 'bia', tenantId: '7', roles: ['AGENT', 'VIEWER'] });
    // Chave nova publicada: o kid desconhecido faz buscar de novo (passado o intervalo mínimo).
    keys = [...keys, { ...ec.publicKey.export({ format: 'jwk' }), kid: 'e1', alg: 'ES256' }];
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 });
    expect(await auth(headers(signed({ ...keycloak, exp: now() + 300 }, ec.privateKey, 'ES256', 'e1')))).toMatchObject({ userId: 'bia' });
    vi.useRealTimers();
    // Troca de algoritmo: HS256 assinado com a chave pública como segredo.
    const pem = rsa.publicKey.export({ format: 'pem', type: 'spki' }).toString();
    const forged = hs(keycloak, 'HS256', pem).split('.');
    expect(await auth(headers(`${enc({ alg: 'HS256', kid: 'r1' })}.${forged[1]}.${forged[2]}`))).toBeNull();
  });

  it('verifyJwt explica o motivo', async () => {
    await expect(verifyJwt(hs({ ...claims, exp: now() - 120 }), { secret: SECRET })).rejects.toThrow('vencido');
    await expect(verifyJwt('abc', { secret: SECRET })).rejects.toThrow('malformado');
  });

  it('claims ausentes: sem usuário não entra; sem empresa fica sem empresa', () => {
    expect(identityFrom({ tenant_id: 'x' })).toBeNull();
    expect(identityFrom({ sub: 'ana' })).toEqual({ userId: 'ana', tenantId: null, roles: [] });
    // Aplicação de várias empresas: sem a claim (ou vazia), ninguém entra.
    for (const claims of [{ sub: 'ana' }, { sub: 'ana', org: '' }]) expect(identityFrom(claims, { tenant: 'org', requireTenant: true })).toBeNull();
    expect(identityFrom({ sub: 'ana', org: 7 }, { tenant: 'org', requireTenant: true })?.tenantId).toBe('7');
  });
});

describe('identificação perguntando à aplicação', () => {
  it('repassa Authorization e cookie, guarda por 30 s e trata 401 como sem login', async () => {
    const calls: Array<Record<string, string>> = [];
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const h = Object.fromEntries(new Headers(init?.headers));
      calls.push(h);
      if (h.cookie === 'SESSION=ok') return Response.json({ id: 42, empresa: 'loja-1', perfis: ['ADMIN'] });
      return new Response(null, { status: 401 });
    }) as unknown as typeof fetch;
    const auth = createAuthenticator({ kind: 'introspect', url: 'http://app:8080/api/me', claims: { user: 'id', tenant: 'empresa', roles: 'perfis' } }, fetchImpl);

    expect(await auth({ cookie: 'SESSION=ok' })).toEqual({ userId: '42', tenantId: 'loja-1', roles: ['ADMIN'] });
    expect(await auth({ cookie: 'SESSION=ok' })).toMatchObject({ userId: '42' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ cookie: 'SESSION=ok', accept: 'application/json' });
    expect(await auth({ cookie: 'SESSION=velha' })).toBeNull();
    expect(await auth({})).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it('erro da aplicação (5xx) não vira "sem login" calado', async () => {
    const auth = createAuthenticator({ kind: 'introspect', url: 'http://app/me' }, (async () => new Response(null, { status: 503 })) as unknown as typeof fetch);
    await expect(auth({ authorization: 'Bearer x' })).rejects.toThrow('respondeu 503');
  });
});

import { createHash, createHmac, createPublicKey, timingSafeEqual, verify, constants, type KeyObject } from 'node:crypto';

/** Quem está pedindo, lido do token ou da própria aplicação. */
export interface Identity {
  userId: string;
  tenantId: string | null;
  roles: string[];
}

export interface ClaimPaths {
  /** Padrão: `sub`. */
  user?: string;
  /** Sem esta claim no token, a pessoa fica sem empresa (aplicação de uma empresa só). Padrão: `tenant_id`. */
  tenant?: string;
  /** Recusa quem chega sem empresa (aplicação de várias empresas). Ligado quando `AUTH_CLAIM_TENANT` é informada. */
  requireTenant?: boolean;
  /** Lista, ou texto separado por espaço ou vírgula (ex.: `realm_access.roles` no Keycloak). Padrão: `roles`. */
  roles?: string;
}

export type AuthConfig =
  | { kind: 'jwt'; secret?: string; jwksUrl?: string; issuer?: string; audience?: string; claims?: ClaimPaths }
  | { kind: 'introspect'; url: string; claims?: ClaimPaths }
  /** Dentro de outra aplicação (pacotes Python e Java): ela identifica a pessoa e assina quem é em `x-dolfinhos-identity`. */
  | { kind: 'embedded'; secret: string; claims?: ClaimPaths };

type Headers = Record<string, string | string[] | undefined>;

/** Lê `a.b.c` num objeto. */
function at(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((v, key) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined), value);
}

/** Monta a identidade a partir das claims (do token ou da resposta da aplicação). */
export function identityFrom(claims: unknown, paths: ClaimPaths = {}): Identity | null {
  const user = at(claims, paths.user ?? 'sub');
  if ((typeof user !== 'string' && typeof user !== 'number') || String(user) === '') return null;
  const tenant = at(claims, paths.tenant ?? 'tenant_id');
  const tenantId = typeof tenant === 'string' || typeof tenant === 'number' ? String(tenant) || null : null;
  if (tenantId === null && paths.requireTenant) return null;
  const rawRoles = at(claims, paths.roles ?? 'roles');
  const roles = Array.isArray(rawRoles) ? rawRoles.map(String) : typeof rawRoles === 'string' ? rawRoles.split(/[\s,]+/).filter(Boolean) : [];
  return { userId: String(user), tenantId, roles };
}

const b64 = (part: string) => Buffer.from(part, 'base64url');

const ASYMMETRIC: Record<string, { hash: string | null; pss?: boolean; ecdsa?: boolean }> = {
  RS256: { hash: 'sha256' },
  RS384: { hash: 'sha384' },
  RS512: { hash: 'sha512' },
  PS256: { hash: 'sha256', pss: true },
  PS384: { hash: 'sha384', pss: true },
  PS512: { hash: 'sha512', pss: true },
  ES256: { hash: 'sha256', ecdsa: true },
  ES384: { hash: 'sha384', ecdsa: true },
  ES512: { hash: 'sha512', ecdsa: true },
  EdDSA: { hash: null },
};
const HMAC: Record<string, string> = { HS256: 'sha256', HS384: 'sha384', HS512: 'sha512' };

export class JwtError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JwtError';
  }
}

interface JwtVerifyOptions {
  /** Segredo compartilhado (HS256/384/512). Com ele, só HMAC é aceito. */
  secret?: string;
  /** Chave pública pelo `kid` (RS, PS, ES, EdDSA). Com ela, HMAC nunca é aceito. */
  key?: (kid: string | undefined) => Promise<KeyObject | null>;
  issuer?: string;
  audience?: string;
  /** Tolerância de relógio. Padrão: 60 s. */
  clockToleranceSec?: number;
  now?: () => number;
}

/**
 * Confere assinatura, validade, emissor e público de um JWT. O algoritmo tem
 * que combinar com o tipo de chave configurado (nunca `none`, nunca HMAC com
 * chave pública), o que fecha a troca de algoritmo.
 */
export async function verifyJwt(token: string, options: JwtVerifyOptions): Promise<Record<string, unknown>> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new JwtError('Token malformado.');
  const [h, p, s] = parts as [string, string, string];
  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(b64(h).toString('utf8'));
    payload = JSON.parse(b64(p).toString('utf8'));
  } catch {
    throw new JwtError('Token malformado.');
  }
  const data = Buffer.from(`${h}.${p}`);
  const signature = b64(s);
  const alg = header.alg ?? '';

  if (options.secret) {
    const hash = HMAC[alg];
    if (!hash) throw new JwtError(`Algoritmo ${alg || 'vazio'} não aceito com segredo compartilhado.`);
    const expected = createHmac(hash, options.secret).update(data).digest();
    if (expected.length !== signature.length || !timingSafeEqual(expected, signature)) throw new JwtError('Assinatura inválida.');
  } else if (options.key) {
    const spec = ASYMMETRIC[alg];
    if (!spec) throw new JwtError(`Algoritmo ${alg || 'vazio'} não aceito com chave pública.`);
    const key = await options.key(header.kid);
    if (!key) throw new JwtError('Chave do token desconhecida.');
    const ok = verify(spec.hash, data, {
      key,
      ...(spec.pss ? { padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST } : {}),
      ...(spec.ecdsa ? { dsaEncoding: 'ieee-p1363' as const } : {}),
    }, signature);
    if (!ok) throw new JwtError('Assinatura inválida.');
  } else {
    throw new JwtError('Nenhuma chave configurada.');
  }

  const now = Math.floor((options.now ?? Date.now)() / 1000);
  const tolerance = options.clockToleranceSec ?? 60;
  if (typeof payload.exp !== 'number') throw new JwtError('Token sem validade (exp).');
  if (now > payload.exp + tolerance) throw new JwtError('Token vencido.');
  if (typeof payload.nbf === 'number' && now + tolerance < payload.nbf) throw new JwtError('Token ainda não vale.');
  if (options.issuer && payload.iss !== options.issuer) throw new JwtError('Emissor do token não confere.');
  if (options.audience) {
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!aud.includes(options.audience)) throw new JwtError('Público do token não confere.');
  }
  return payload;
}

/** Chaves públicas de um JWKS, com cache de 10 min e nova busca (no máximo a cada 30 s) quando aparece um `kid` novo. */
export function jwksKeys(url: string, doFetch: typeof fetch = fetch) {
  let keys = new Map<string, KeyObject>();
  let fetchedAt = 0;
  let pending: Promise<void> | null = null;
  const refresh = () =>
    (pending ??= (async () => {
      try {
        const res = await doFetch(url, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`JWKS respondeu ${res.status}.`);
        const { keys: list } = (await res.json()) as { keys?: Array<Record<string, unknown>> };
        const next = new Map<string, KeyObject>();
        for (const jwk of list ?? []) {
          if (jwk.use === 'enc') continue;
          try {
            next.set(String(jwk.kid ?? ''), createPublicKey({ key: jwk as any, format: 'jwk' }));
          } catch {
            // Chave de tipo que o Node não lê: fica de fora.
          }
        }
        keys = next;
        fetchedAt = Date.now();
      } finally {
        pending = null;
      }
    })());
  return async (kid: string | undefined): Promise<KeyObject | null> => {
    const age = Date.now() - fetchedAt;
    const pick = () => (kid === undefined ? (keys.size === 1 ? [...keys.values()][0]! : null) : (keys.get(kid) ?? null));
    if (age > 600_000 || (!pick() && age > 30_000)) await refresh();
    return pick();
  };
}

function bearer(headers: Headers) {
  const raw = headers.authorization;
  const value = Array.isArray(raw) ? raw[0] : raw;
  const match = value?.match(/^Bearer\s+(.+)$/i);
  return match ? match[1]!.trim() : null;
}

/**
 * Lê quem está pedindo. Com JWT, confere o token localmente; com
 * `introspect`, pergunta à própria aplicação (repassando o Authorization e o
 * cookie da pessoa), com cache de 30 s por token.
 */
export function createAuthenticator(config: AuthConfig, doFetch: typeof fetch = fetch): (headers: Headers) => Promise<Identity | null> {
  if (config.kind === 'jwt') {
    const key = config.jwksUrl ? jwksKeys(config.jwksUrl, doFetch) : undefined;
    if (!config.secret && !key) throw new Error('Configure AUTH_JWT_SECRET ou AUTH_JWKS_URL.');
    return async (headers) => {
      const token = bearer(headers);
      if (!token) return null;
      try {
        const claims = await verifyJwt(token, {
          ...(config.secret ? { secret: config.secret } : { key: key! }),
          ...(config.issuer ? { issuer: config.issuer } : {}),
          ...(config.audience ? { audience: config.audience } : {}),
        });
        return identityFrom(claims, config.claims);
      } catch (error) {
        if (error instanceof JwtError) return null;
        throw error;
      }
    };
  }

  if (config.kind === 'embedded') {
    return async (headers) => {
      const signed = headers['x-dolfinhos-identity'];
      if (typeof signed !== 'string') return null;
      try {
        return identityFrom(await verifyJwt(signed, { secret: config.secret }));
      } catch (error) {
        if (error instanceof JwtError) return null;
        throw error;
      }
    };
  }

  const cache = new Map<string, { at: number; identity: Identity | null }>();
  return async (headers) => {
    const forward: Record<string, string> = {};
    for (const name of ['authorization', 'cookie']) {
      const value = headers[name];
      if (typeof value === 'string') forward[name] = value;
    }
    if (!Object.keys(forward).length) return null;
    // Guarda só o hash: o token não fica em memória como chave.
    const id = createHash('sha256').update(JSON.stringify(forward)).digest('hex');
    const hit = cache.get(id);
    if (hit && Date.now() - hit.at < 30_000) return hit.identity;
    const res = await doFetch(config.url, { headers: { ...forward, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    let identity: Identity | null = null;
    if (res.ok) identity = identityFrom(await res.json(), config.claims);
    else if (res.status !== 401 && res.status !== 403) throw new Error(`A aplicação respondeu ${res.status} ao identificar o usuário (${config.url}).`);
    if (cache.size > 1000) cache.clear();
    cache.set(id, { at: Date.now(), identity });
    return identity;
  };
}

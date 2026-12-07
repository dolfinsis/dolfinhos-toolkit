export interface DoctorOptions {
  /** Rotas do Dolfinhos na aplicação rodando. */
  url: string;
  /** Token de quem administra (Bearer). */
  token?: string;
  /** Cookie de sessão, para aplicações com login por cookie. */
  cookie?: string;
  /** Pula a conversa de teste com o modelo. */
  skipModel?: boolean;
  fetch?: typeof fetch;
  log?: (line: string) => void;
}

type Check = { ok: boolean; message: string };

/**
 * Confere, com a aplicação no ar, o caminho que a pessoa vai fazer: a página
 * do Studio, o login, as ações descobertas e uma resposta do modelo. Para
 * cada problema, diz o que mudar.
 */
export async function doctor(options: DoctorOptions): Promise<number> {
  const doFetch = options.fetch ?? fetch;
  const log = options.log ?? ((line: string) => console.log(line));
  const url = options.url.replace(/\/+$/, '');
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = options.token.startsWith('Bearer ') ? options.token : `Bearer ${options.token}`;
  if (options.cookie) headers.cookie = options.cookie;
  const results: Check[] = [];
  const report = (check: Check) => {
    results.push(check);
    log(`${check.ok ? '✓' : '✗'} ${check.message}`);
  };

  // 1. A aplicação está no ar e o módulo está registrado?
  let studio: Response;
  try {
    studio = await doFetch(`${url}/studio`, { signal: AbortSignal.timeout(10_000) });
  } catch {
    report({ ok: false, message: `A aplicação não respondeu em ${url}. Ela está rodando? Se a porta ou o caminho forem outros, passe --url.` });
    return 1;
  }
  if (studio.status === 404) {
    report({
      ok: false,
      message:
        `Nada em ${url}/studio. Confira se DolfinhosModule.forRoot(...) está nos imports do AppModule. ` +
        'Com app.setGlobalPrefix, inclua o prefixo na --url (ex.: http://localhost:3000/api/dolfinhos).',
    });
    return 1;
  }
  report(studio.ok ? { ok: true, message: `Studio em ${url}/studio` } : { ok: false, message: `${url}/studio respondeu ${studio.status}.` });

  // 2. O login chega ao Dolfinhos e a pessoa administra?
  if (!options.token && !options.cookie) {
    report({ ok: false, message: 'Sem --token (ou --cookie) de quem administra: não dá para conferir o login, as ações e o modelo.' });
    return 1;
  }
  const settings = await doFetch(`${url}/settings`, { headers });
  if (settings.status === 401) {
    report({
      ok: false,
      message:
        'O Dolfinhos não reconheceu o usuário (401). O "context" do dolfinhos.config.ts não achou o usuário em req.user: ' +
        'confira se o guard de autenticação roda nas rotas /dolfinhos (guard global, ou guards: [SeuGuard] no defineDolfinhos) ' +
        'e se os campos (id, roles, tenantId) batem com o seu usuário. O token também pode estar vencido.',
    });
    return 1;
  }
  if (settings.status === 403) {
    report({
      ok: false,
      message:
        'Você entrou, mas não administra (403). O usuário precisa de um dos papéis de adminRoles (padrão: ADMIN) em actor.roles. ' +
        'Ajuste adminRoles ou o "roles" do context no dolfinhos.config.ts.',
    });
    return 1;
  }
  if (!settings.ok) {
    report({ ok: false, message: `${url}/settings respondeu ${settings.status}. Veja o log da aplicação.` });
    return 1;
  }
  report({ ok: true, message: 'Login reconhecido, com permissão de administrar' });

  // 3. As rotas viraram ações?
  const caps = await doFetch(`${url}/capabilities`, { headers });
  const list = caps.ok ? ((await caps.json().catch(() => [])) as unknown[]) : [];
  if (!caps.ok) report({ ok: false, message: `${url}/capabilities respondeu ${caps.status}.` });
  else if (!list.length) {
    report({
      ok: false,
      message:
        'Nenhuma rota virou ação. Rotas públicas (@Public), SSE e upload ficam de fora, e só entram as que têm guard de autenticação. ' +
        'Para incluir à mão, marque o método com @AiCapability().',
    });
  } else report({ ok: true, message: `${list.length} ${list.length === 1 ? 'ação descoberta' : 'ações descobertas'} nas rotas da aplicação` });

  // 4. O modelo responde?
  if (!options.skipModel) {
    const outcome = await askModel(doFetch, url, headers);
    report(outcome);
  }

  const failed = results.filter((r) => !r.ok).length;
  log(failed ? `\n${failed} ${failed === 1 ? 'problema' : 'problemas'}.` : '\nTudo certo. Abra o Studio e converse com o assistente.');
  return failed ? 1 : 0;
}

async function askModel(doFetch: typeof fetch, url: string, headers: Record<string, string>): Promise<Check> {
  let res: Response;
  try {
    res = await doFetch(url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ message: 'Teste do dolfinhos doctor: responda só "ok", sem usar ferramentas.' }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    return { ok: false, message: `O modelo não respondeu: ${(error as Error).message}` };
  }
  if (res.status === 404) return { ok: false, message: 'O chat não está ligado: falta "pod" (o defineDolfinhos já monta um).' };
  if (!res.ok || !res.body) return { ok: false, message: `O chat respondeu ${res.status}.` };
  const text = await res.text();
  const events = text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => {
      try {
        return JSON.parse(line.slice(6)) as { type?: string; message?: string; code?: string };
      } catch {
        return {};
      }
    });
  const error = events.find((e) => e.type === 'run.error');
  if (error) {
    const hint = error.code === 'provider_error' ? ' Confira a chave do modelo no .env e o nome do modelo (DOLFINHOS_MODEL).' : '';
    return { ok: false, message: `O modelo falhou: ${error.message ?? error.code}.${hint}` };
  }
  if (events.some((e) => e.type === 'run.completed')) return { ok: true, message: 'O modelo respondeu' };
  return { ok: false, message: 'A conversa terminou sem resposta do modelo. Veja o log da aplicação.' };
}

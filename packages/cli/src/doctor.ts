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
    report({ ok: false, message: `The application didn't answer at ${url}. Is it running? If the port or path is different, pass --url.` });
    return 1;
  }
  if (studio.status === 404) {
    report({
      ok: false,
      message:
        `Nothing at ${url}/studio. Check that DolfinhosModule.forRoot(...) is in the imports of your AppModule. ` +
        'With app.setGlobalPrefix, include the prefix in --url (e.g. http://localhost:3000/api/dolfinhos).',
    });
    return 1;
  }
  report(studio.ok ? { ok: true, message: `Studio at ${url}/studio` } : { ok: false, message: `${url}/studio answered ${studio.status}.` });

  // 2. O login chega ao Dolfinhos e a pessoa administra?
  if (!options.token && !options.cookie) {
    report({ ok: false, message: "No administrator --token (or --cookie): can't check the login, the actions and the model." });
    return 1;
  }
  const settings = await doFetch(`${url}/settings`, { headers });
  if (settings.status === 401) {
    report({
      ok: false,
      message:
        'Dolfinhos did not recognize the user (401). The "context" in dolfinhos.config.ts found no user in req.user: ' +
        'check that your auth guard runs on the /dolfinhos routes (a global guard, or guards: [YourGuard] in defineDolfinhos) ' +
        'and that the fields (id, roles, tenantId) match your user. The token may also have expired.',
    });
    return 1;
  }
  if (settings.status === 403) {
    report({
      ok: false,
      message:
        'You are signed in, but not as an administrator (403). The user needs one of the adminRoles (default: ADMIN) in actor.roles. ' +
        'Adjust adminRoles, or "roles" in the context, in dolfinhos.config.ts.',
    });
    return 1;
  }
  if (!settings.ok) {
    report({ ok: false, message: `${url}/settings answered ${settings.status}. Check the application log.` });
    return 1;
  }
  report({ ok: true, message: 'Login recognized, with administrator permission' });

  // 3. As rotas viraram ações?
  const caps = await doFetch(`${url}/capabilities`, { headers });
  const list = caps.ok ? ((await caps.json().catch(() => [])) as Array<{ name: string; reviewed?: boolean; unreadable?: string[] }>) : [];
  if (!caps.ok) report({ ok: false, message: `${url}/capabilities answered ${caps.status}.` });
  else if (!list.length) {
    report({
      ok: false,
      message:
        'No route became an action. Public routes (@Public), SSE and uploads are left out, and only routes with an auth guard are included. ' +
        'To include one by hand, mark the method with @AiCapability().',
    });
  } else report({ ok: true, message: `${list.length} ${list.length === 1 ? 'action' : 'actions'} found in the application routes` });

  // Aviso, não problema: funciona, mas a IA escolhe ações lendo um texto que ninguém conferiu.
  const unreviewed = list.filter((c) => c.reviewed === false).map((c) => c.name);
  if (unreviewed.length) {
    log(`! Descriptions written by the AI and not reviewed (${unreviewed.length}): ${unreviewed.slice(0, 10).join(', ')}${unreviewed.length > 10 ? '…' : ''}. Check them in dolfinhos.capabilities.json and delete "reviewed": false.`);
  }

  // Aviso: a ação existe, mas a IA teria de adivinhar o que mandar.
  const blind = list.filter((c) => c.unreadable?.length).map((c) => `${c.name} (${c.unreadable!.map((u) => (u === 'body' ? 'body' : 'filters')).join(' and ')})`);
  if (blind.length) {
    log(`! The AI can't see the fields of these actions (${blind.length}): ${blind.slice(0, 10).join(', ')}${blind.length > 10 ? '…' : ''}. Declare a DTO with class-validator or @nestjs/swagger, or a Zod schema.`);
  }

  // 4. O modelo responde?
  if (!options.skipModel) {
    const outcome = await askModel(doFetch, url, headers);
    report(outcome);
  }

  const failed = results.filter((r) => !r.ok).length;
  log(failed ? `\n${failed} ${failed === 1 ? 'problem' : 'problems'}.` : '\nAll good. Open the Studio and talk to the assistant.');
  return failed ? 1 : 0;
}

async function askModel(doFetch: typeof fetch, url: string, headers: Record<string, string>): Promise<Check> {
  let res: Response;
  try {
    res = await doFetch(url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ message: 'dolfinhos doctor test: answer only "ok", without using tools.' }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    return { ok: false, message: `The model didn't answer: ${(error as Error).message}` };
  }
  if (res.status === 404) return { ok: false, message: 'The chat is off: "pod" is missing (defineDolfinhos builds one for you).' };
  if (!res.ok || !res.body) return { ok: false, message: `The chat answered ${res.status}.` };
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
    const hint = error.code === 'provider_error' ? ' Check the model key in .env and the model name (DOLFINHOS_MODEL).' : '';
    return { ok: false, message: `The model failed: ${error.message ?? error.code}.${hint}` };
  }
  if (events.some((e) => e.type === 'run.completed')) return { ok: true, message: 'The model answered' };
  return { ok: false, message: 'The conversation ended without an answer from the model. Check the application log.' };
}

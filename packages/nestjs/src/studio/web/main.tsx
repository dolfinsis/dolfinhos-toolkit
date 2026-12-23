import { DolfinhosStudio, StudioProvider } from '@dolfinhos/studio';
import '@dolfinhos/studio/styles.css';
import './page.css';
import { StrictMode, useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Chat } from './Chat.js';
import { locale, tr } from './lang.js';

document.title = `${tr('AI assistant', 'Assistente de IA')} · ${document.getElementById('root')!.dataset.appName ?? ''}`;

const KEY = 'dolfinhos.token';

/**
 * O token chega depois do `#` (o navegador não manda essa parte ao servidor
 * nem a logs). Fica só nesta aba e sai do endereço na hora.
 */
function takeToken(): string | null {
  const match = location.hash.match(/(?:^#|&)token=([^&]+)/);
  if (match) {
    sessionStorage.setItem(KEY, decodeURIComponent(match[1]!));
    history.replaceState(null, '', location.pathname + location.search);
  }
  return sessionStorage.getItem(KEY);
}

/** `member`: entrou, mas não administra (só conversa). */
type State = 'loading' | 'admin' | 'member' | 'expired' | 'offline';
type View = 'chat' | 'admin';

function Page({ appName, appUrl, endpoint }: { appName: string; appUrl: string | null; endpoint: string }) {
  const [token] = useState(takeToken);
  const [state, setState] = useState<State>('loading');
  const [view, setView] = useState<View>(() => (location.hash === '#admin' ? 'admin' : 'chat'));
  const headers = useCallback((): Record<string, string> => (token ? { authorization: `Bearer ${token}` } : {}), [token]);

  // Qualquer 401 no meio do uso (token venceu) leva para a tela de sessão vencida.
  const guarded = useMemo<typeof fetch>(
    () => async (input, init) => {
      const res = await fetch(input, { ...init, credentials: 'same-origin' });
      if (res.status === 401) {
        sessionStorage.removeItem(KEY);
        setState('expired');
      }
      return res;
    },
    [],
  );

  useEffect(() => {
    // Só quem administra vê a administração: as regras da empresa são o teste mais simples.
    guarded(`${endpoint}/settings`, { headers: headers() })
      .then((res) => setState((s) => (s === 'expired' ? s : res.ok ? 'admin' : res.status === 403 ? 'member' : res.status === 401 ? 'expired' : 'offline')))
      .catch(() => setState('offline'));
  }, [guarded, headers, endpoint]);

  const choose = (next: View) => {
    setView(next);
    history.replaceState(null, '', location.pathname + location.search + (next === 'admin' ? '#admin' : ''));
  };
  const signedIn = state === 'admin' || state === 'member';

  const back = appUrl ? (
    <a className="dlf-button dlf-button--primary" href={appUrl}>
      {tr('Back to', 'Voltar para')} {appName}
    </a>
  ) : null;

  return (
    <div className="dlf page">
      <header className="page-header">
        <strong>{appName}</strong>
        <span className="dlf-muted">{tr('AI assistant', 'Assistente de IA')}</span>
        {state === 'admin' && (
          <nav className="page-nav" aria-label={tr('Areas', 'Áreas')}>
            <button type="button" className="page-nav-link" aria-current={view === 'chat' ? 'page' : undefined} onClick={() => choose('chat')}>
              {tr('Chat', 'Conversar')}
            </button>
            <button type="button" className="page-nav-link" aria-current={view === 'admin' ? 'page' : undefined} onClick={() => choose('admin')}>
              {tr('Administration', 'Administração')}
            </button>
          </nav>
        )}
      </header>
      <main className="page-main">
        {state === 'loading' && <p className="dlf-muted" role="status">{tr('Loading…', 'Carregando…')}</p>}
        {state === 'expired' && (
          <section className="page-message">
            <h1>{tr('Sign in from the application', 'Entre pela aplicação')}</h1>
            <p>{token ? tr('Your session expired.', 'Sua sessão venceu.') : tr('We couldn\'t find your login.', 'Não encontramos o seu login.')} {tr('Open this page from the menu of', 'Abra esta tela pelo menu de')} {appName} {tr('to sign in again.', 'para entrar de novo.')}</p>
            {back}
          </section>
        )}
        {state === 'offline' && (
          <section className="page-message">
            <h1>{tr('Couldn\'t load', 'Não foi possível carregar')}</h1>
            <p>{tr('The AI server didn\'t answer. Try again in a moment.', 'O servidor da IA não respondeu. Tente de novo em alguns instantes.')}</p>
            <button type="button" className="dlf-button dlf-button--secondary" onClick={() => location.reload()}>
              {tr('Try again', 'Tentar de novo')}
            </button>
          </section>
        )}
        {signedIn && (view === 'chat' || state === 'member') && <Chat endpoint={endpoint} headers={headers} fetch={guarded} />}
        {state === 'admin' && view === 'admin' && (
          <StudioProvider endpoint={endpoint} headers={headers} fetch={guarded} locale={locale}>
            <DolfinhosStudio />
          </StudioProvider>
        )}
      </main>
    </div>
  );
}

// A aplicação abriu de novo esta aba com outro login (só o `#` muda, a página não recarrega).
window.addEventListener('hashchange', () => {
  if (/(?:^#|&)token=/.test(location.hash)) {
    takeToken();
    location.reload();
  }
});

const root = document.getElementById('root')!;
createRoot(root).render(
  <StrictMode>
    <Page appName={root.dataset.appName || tr('the application', 'a aplicação')} appUrl={root.dataset.appUrl || null} endpoint={root.dataset.endpoint || '/dolfinhos'} />
  </StrictMode>,
);

import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { browserLocale, createStudioClient, StudioContextProvider, translator, type StudioClientOptions, type StudioLabels } from './api.js';

export interface StudioProviderProps extends Omit<StudioClientOptions, 'locale'> {
  children: ReactNode;
  labels?: StudioLabels;
  /** Idioma dos textos, datas e números: português (`pt-…`) ou inglês. Padrão: o do navegador. */
  locale?: string;
  /** Navegação da aplicação para os links do Studio (sem recarregar a página). */
  navigate?: (href: string) => void;
}

const never = () => () => {};

/**
 * Conecta as telas do Studio às rotas do Dolfinhos. Os componentes usam a
 * classe `dlf`; importe `dolfinhos/studio/styles.css` e ajuste as variáveis
 * `--dlf-*` para o visual da aplicação.
 */
export function StudioProvider({ children, endpoint, headers, fetch, labels, locale: chosen, navigate }: StudioProviderProps) {
  // No servidor (SSR) sai em inglês; o navegador troca ao assumir a página.
  const detected = useSyncExternalStore(never, browserLocale, () => 'en-US');
  const locale = chosen ?? detected;
  // Os cabeçalhos são lidos a cada pedido; o cliente só muda se o endereço ou o idioma mudar.
  const client = useMemo(
    () => createStudioClient({ ...(endpoint ? { endpoint } : {}), ...(headers ? { headers } : {}), ...(fetch ? { fetch } : {}), locale }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [endpoint, locale],
  );
  const value = useMemo(() => ({ client, labels: labels ?? {}, locale, tr: translator(locale), ...(navigate ? { navigate } : {}) }), [client, labels, locale, navigate]);
  return <StudioContextProvider value={value}>{children}</StudioContextProvider>;
}

export { createStudioClient, StudioError, browserLocale, translator, useStudio } from './api.js';
export type * from './api.js';
export { ApprovalsInbox } from './Approvals.js';
export type { ApprovalsInboxProps } from './Approvals.js';
export { AuditLog } from './Audit.js';
export { AutomationsEditor } from './Automations.js';
export { TaskBoard } from './Board.js';
export { BehaviorSettings } from './Behavior.js';
export { ModelSettings, ProviderKeys } from './Keys.js';
export { KnowledgeBase } from './Knowledge.js';
export { MemoryBrowser, MyMemory } from './Memory.js';
export { OperatorsTeam } from './Operators.js';
export { ReportsList } from './Reports.js';
export { describeCron, SchedulesEditor } from './Schedules.js';
export { TeamMemory } from './TeamMemory.js';
export { DolfinhosStudio } from './Studio.js';
export type { DolfinhosStudioProps, StudioSection } from './Studio.js';
export { UsageReport } from './Usage.js';

import { useState, type ReactNode } from 'react';
import { useStudio, type Text } from './api.js';
import { ApprovalsInbox } from './Approvals.js';
import { AuditLog } from './Audit.js';
import { AutomationsEditor } from './Automations.js';
import { TaskBoard } from './Board.js';
import { BehaviorSettings } from './Behavior.js';
import { ModelSettings } from './Keys.js';
import { KnowledgeBase } from './Knowledge.js';
import { MemoryBrowser } from './Memory.js';
import { OperatorsTeam } from './Operators.js';
import { ReportsList } from './Reports.js';
import { SchedulesEditor } from './Schedules.js';
import { TeamMemory } from './TeamMemory.js';
import { Tabs } from './ui.js';
import { UsageReport } from './Usage.js';

export type StudioSection = 'approvals' | 'board' | 'reports' | 'operators' | 'behavior' | 'automations' | 'knowledge' | 'memory' | 'usage' | 'keys' | 'audit';

const LABELS: Record<StudioSection, Text> = {
  approvals: ['Approvals', 'Aprovações'],
  board: ['Tasks', 'Tarefas'],
  reports: ['Reports', 'Relatórios'],
  operators: ['Operators', 'Operadores'],
  behavior: ['Rules', 'Regras'],
  automations: ['Automations', 'Automações'],
  knowledge: ['Knowledge', 'Conhecimento'],
  memory: ['Memory', 'Memória'],
  usage: ['Costs', 'Custos'],
  keys: ['AI model', 'Modelo de IA'],
  audit: ['Audit', 'Auditoria'],
};

export interface DolfinhosStudioProps {
  /** Quais abas mostrar, nesta ordem. Padrão: todas. */
  sections?: StudioSection[];
  /** Aba controlada pela aplicação (ex.: guardada na URL). */
  section?: StudioSection;
  defaultSection?: StudioSection;
  onSectionChange?: (section: StudioSection) => void;
  /** Moeda da tabela de preços, para o campo de limite de gasto. */
  currency?: string | null;
  /** Pedidos esperando (mostra o número na aba). */
  pendingApprovals?: number;
  onPendingApprovalsChange?: (count: number) => void;
}

/** Todas as telas de administração do Dolfinhos em abas. Use dentro de `<StudioProvider>`. */
export function DolfinhosStudio({ sections, section, defaultSection, onSectionChange, currency, pendingApprovals, onPendingApprovalsChange }: DolfinhosStudioProps) {
  const { tr } = useStudio();
  const visible = sections ?? (Object.keys(LABELS) as StudioSection[]);
  const [own, setOwn] = useState<StudioSection>(defaultSection ?? visible[0]!);
  const [pending, setPending] = useState<number | undefined>(pendingApprovals);
  const current = section ?? own;
  const select = (s: StudioSection) => {
    setOwn(s);
    onSectionChange?.(s);
  };
  const onCount = (n: number) => {
    setPending(n);
    onPendingApprovalsChange?.(n);
  };

  const panels: Record<StudioSection, () => ReactNode> = {
    approvals: () => <ApprovalsInbox onCount={onCount} />,
    board: () => <TaskBoard />,
    reports: () => <ReportsList />,
    operators: () => <OperatorsTeam />,
    behavior: () => <BehaviorSettings currency={currency ?? null} />,
    automations: () => (
      <div className="dlf-stack">
        <SchedulesEditor />
        <AutomationsEditor />
      </div>
    ),
    knowledge: () => <KnowledgeBase />,
    memory: () => (
      <div className="dlf-stack">
        <TeamMemory />
        <MemoryBrowser />
      </div>
    ),
    usage: () => <UsageReport />,
    keys: () => <ModelSettings />,
    audit: () => <AuditLog />,
  };

  return (
    <div className="dlf dlf-studio">
      <Tabs
        label={tr('AI assistant areas', 'Áreas do assistente de IA')}
        value={current}
        onChange={select}
        tabs={visible.map((id) => ({ id, label: tr(...LABELS[id]), ...(id === 'approvals' ? { count: pendingApprovals ?? pending ?? 0 } : {}) }))}
      />
      <div role="tabpanel" id={`dlf-panel-${current}`} aria-labelledby={`dlf-tab-${current}`} tabIndex={0} style={{ outlineOffset: 4 }}>
        {panels[current]()}
      </div>
    </div>
  );
}

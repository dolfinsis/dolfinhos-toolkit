import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactView, formatArtifactValue, type Artifact } from '../src/index.js';

afterEach(cleanup);

const columns: Artifact['columns'] = [
  { key: 'mes', label: 'Mês' },
  { key: 'total', label: 'Total', type: 'money', currency: 'BRL' },
  { key: 'margem', label: 'Margem', type: 'percent' },
];
const rows = [
  { mes: 'Outubro', total: 1200.5, margem: 0.25 },
  { mes: 'Novembro', total: 1800, margem: null },
];

describe('ArtifactView', () => {
  it('tabela com números em pt-BR e vazio como travessão', () => {
    render(<ArtifactView artifact={{ kind: 'table', title: 'Vendas', columns, rows }} />);
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Mês', 'Total', 'Margem']);
    expect(within(table).getByText(/R\$\s1\.200,50/)).toBeTruthy();
    expect(within(table).getByText('25%')).toBeTruthy();
    expect(within(table).getByText('—')).toBeTruthy();
    expect(screen.getByRole('figure', { name: 'Vendas' })).toBeTruthy();
  });

  it('gráfico com os dados acessíveis numa tabela logo abaixo', () => {
    const { container } = render(<ArtifactView artifact={{ kind: 'chart', title: 'Vendas por mês', columns, rows, chart: { type: 'bar', x: 'mes', y: ['total'] }, note: 'Só 2 meses.' }} />);
    expect(container.querySelectorAll('rect')).toHaveLength(2);
    expect(screen.getByText('Ver os dados (2)')).toBeTruthy();
    expect(screen.getByRole('table', { hidden: true })).toBeTruthy();
    expect(screen.getByText('Só 2 meses.')).toBeTruthy();
    render(<ArtifactView artifact={{ kind: 'chart', title: 'Participação', columns, rows, chart: { type: 'pie', x: 'mes', y: ['total'] } }} />);
    expect(screen.getByText('Outubro · 40%')).toBeTruthy();
  });

  it('formata datas e booleanos', () => {
    expect(formatArtifactValue('2026-12-04', { key: 'd', label: 'D', type: 'date' })).toBe('04/12/2026');
    expect(formatArtifactValue(true, { key: 'b', label: 'B' })).toBe('Sim');
  });
});

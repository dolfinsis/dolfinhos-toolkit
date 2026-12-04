import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AVATAR_COLORS, EXPRESSIONS, expressionFor, HEAD_SHAPES, headSvg } from '../src/index.js';
import { OperatorHead } from '../src/react.js';

const parse = (svg: string) => new DOMParser().parseFromString(svg, 'image/svg+xml');

describe('headSvg', () => {
  it('toda combinação gera SVG válido, sem boca: só contorno, sinal e dois olhos', () => {
    for (const shape of HEAD_SHAPES)
      for (const expression of EXPRESSIONS) {
        const doc = parse(headSvg({ shape, color: '#0f766e' }, { expression }));
        expect(doc.querySelector('parsererror')).toBeNull();
        expect(doc.documentElement.getAttribute('class')).toBe(`dlf-head dlf-${expression}`);
        expect(doc.querySelectorAll('.dlf-signal').length).toBe(1);
        expect(doc.querySelector('.dlf-eyes')!.children.length).toBe(2);
      }
  });

  it('dados ruins do banco não viram markup: cor e forma inválidas caem no padrão e o nome é escapado', () => {
    const svg = headSvg({ shape: 'x' as never, color: '"/><script>alert(1)</script>' }, { title: 'Zé <b>"x"</b>' });
    expect(svg).not.toContain('<script>');
    expect(svg).not.toContain('<b>');
    expect(svg).toContain('id="dlf-g2563eb"');
    expect(parse(svg).querySelector('parsererror')).toBeNull();
    expect(parse(svg).querySelector('title')!.textContent).toBe('Zé <b>"x"</b>');
  });

  it('as cores da família contrastam com fundo branco, mesmo no ponto mais claro do degradê', () => {
    const lum = (hex: string) => {
      const c = (i: number) => {
        const v = parseInt(hex.slice(i, i + 2), 16) / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * c(1) + 0.7152 * c(3) + 0.0722 * c(5);
    };
    for (const color of AVATAR_COLORS) {
      const top = parse(headSvg({ shape: 'circle', color })).querySelector('stop')!.getAttribute('stop-color')!;
      expect(1.05 / (lum(top) + 0.05)).toBeGreaterThanOrEqual(3);
    }
  });

  it('fundo escuro clareia a cor', () => {
    expect(headSvg({ shape: 'circle', color: '#0f766e' }, { background: 'dark' })).not.toContain('dlf-g0f766e');
  });

  it('corte pequeno: contorno fechado e sem sinal', () => {
    const spec = { shape: 'square' as const, color: '#2563eb' };
    expect(headSvg(spec, { size: 64 })).toContain('stroke-dasharray');
    const tiny = headSvg(spec, { size: 16 });
    expect(tiny).not.toContain('stroke-dasharray');
    expect(parse(tiny).querySelector('.dlf-signal')).toBeNull();
  });

  it('sem título o rosto é decorativo; sem animação quando pedido', () => {
    expect(headSvg({ shape: 'circle', color: '#4f46e5' })).toContain('aria-hidden="true"');
    const still = headSvg({ shape: 'circle', color: '#4f46e5' }, { animated: false });
    expect(still).not.toContain('<style>');
    // Sem a classe da expressão: o CSS de outro rosto animado na mesma página não anima este.
    expect(still).toContain('class="dlf-head"');
  });
});

describe('expressionFor', () => {
  it('segue os eventos do painel', () => {
    expect(expressionFor('run.started')).toBe('thinking');
    expect(expressionFor('text.delta')).toBe('speaking');
    expect(expressionFor('tool.calling')).toBe('working');
    expect(expressionFor('tool.approval_required')).toBe('waiting');
    expect(expressionFor('run.completed', 'completed')).toBe('happy');
    expect(expressionFor('run.completed', 'awaiting_approval')).toBe('waiting');
    expect(expressionFor('run.error')).toBe('error');
    expect(expressionFor(undefined)).toBe('idle');
  });
});

describe('OperatorHead', () => {
  it('renderiza com nome acessível', () => {
    const { getByRole } = render(<OperatorHead avatar={{ shape: 'hexagon', color: '#7c3aed' }} title="Marina" expression="happy" size={32} />);
    expect(getByRole('img', { name: 'Marina' }).getAttribute('width')).toBe('32');
  });
});

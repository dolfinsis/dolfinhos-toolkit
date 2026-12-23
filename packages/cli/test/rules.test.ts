import { describe, expect, it } from 'vitest';
import { checkRules, parseRuleCases, recordRules, type RuleCase } from '../src/rules.js';

/** Aplicação falsa: `excluir` é proibida para AGENTE; valor alto pergunta. */
const app = (async (url: string, init?: RequestInit) => {
  if (url.endsWith('/capabilities')) return Response.json([{ name: 'listar' }, { name: 'excluir' }]);
  const { cases } = JSON.parse(String(init?.body)) as { cases: Array<Record<string, any>> };
  expect(cases.length).toBeLessThanOrEqual(100);
  expect(cases.every((c) => !('expect' in c))).toBe(true);
  return Response.json(
    cases.map((c) => (c.capability === 'sumiu' ? { outcome: 'missing' } : c.capability === 'excluir' && c.role === 'AGENTE' ? { outcome: 'deny', rule: 'r1', reason: 'Só admin.' } : { outcome: c.input ? 'ask' : 'auto' })),
  );
}) as typeof fetch;
const base = { url: 'http://app/dolfinhos/', token: 'tk', fetch: app };

describe('rules', () => {
  it('record cruza ações e papéis, preserva os casos à mão e tira o que sumiu', async () => {
    const mine: RuleCase = { capability: 'listar', role: 'AGENTE', input: { valor: 9 }, expect: 'auto' };
    const result = await recordRules({ ...base, roles: ['ADMIN', 'AGENTE'], cases: [mine, { capability: 'sumiu', expect: 'ask' }] });
    expect(result.removed).toEqual(['sumiu']);
    expect(result.cases).toHaveLength(5);
    expect(result.cases).toContainEqual({ ...mine, expect: 'ask' });
    expect(result.cases).toContainEqual({ capability: 'excluir', role: 'AGENTE', expect: 'deny' });
    // Rodar de novo não duplica.
    expect((await recordRules({ ...base, roles: ['ADMIN', 'AGENTE'], cases: result.cases })).cases).toEqual(result.cases);
  });

  it('check mostra só o que mudou, em lotes de 100', async () => {
    const lines: string[] = [];
    const same = Array.from({ length: 150 }, (): RuleCase => ({ capability: 'listar', role: 'ADMIN', expect: 'auto' }));
    const { failed, uncovered } = await checkRules({ ...base, cases: [...same, { capability: 'excluir', role: 'AGENTE', expect: 'ask' }], log: (l) => lines.push(l) });
    expect(failed).toBe(1);
    expect(lines).toEqual(['CHANGED excluir (AGENTE): was "asks for approval", now "is forbidden" [r1]. Só admin.']);
    expect(uncovered).toEqual([]);
    expect((await checkRules({ ...base, cases: same })).uncovered).toEqual(['excluir']);
  });

  it('arquivo editado errado é erro claro', () => {
    expect(() => parseRuleCases('{}', 'a.json')).toThrow('must be a list');
    expect(() => parseRuleCases('[{"capability":"x","expect":"talvez"}]', 'a.json')).toThrow('case 1');
  });
});

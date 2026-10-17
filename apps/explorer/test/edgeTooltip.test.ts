import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@verdant/core/browser';
import { edgeTooltip, cardinalityText } from '../app/utils/edgeTooltip';
import type { EdgeMeta } from '../app/utils/focusLayout';

const pagila = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/pagila.json'), 'utf8')));
const rel = (id: string) => pagila.analysis.relationships.find((r) => r.id === id)!;

describe('edgeTooltip', () => {
  it('describes a foreign key: constraint name, column pairs, cardinality and actions', () => {
    const r = rel('public.film.film_language_id_fkey');
    const meta: EdgeMeta = { kind: 'fk', from: r.from, to: r.to, rel: r, selfLoop: false };
    const t = edgeTooltip(pagila, meta);
    expect(t.title).toBe('film_language_id_fkey');
    expect(t.lines).toContain('film.language_id → language.language_id');
    expect(t.lines).toContain('many-to-one, mandatory');
    expect(t.lines.some((l) => /^ON DELETE RESTRICT · ON UPDATE CASCADE$/.test(l))).toBe(true);
  });
  it('cardinality text covers optional and one-to-one', () => {
    expect(cardinalityText({ fromCardinality: 'many', fromOptional: true })).toBe('many-to-one, optional');
    expect(cardinalityText({ fromCardinality: 'one', fromOptional: false })).toBe('one-to-one, mandatory');
  });
  it('describes junction, view and partition edges', () => {
    expect(edgeTooltip(pagila, { kind: 'junction', from: 'public.film', to: 'public.actor', junction: 'public.film_actor', selfLoop: false })).toEqual({ title: 'film_actor', lines: ['many-to-many: film ↔ actor', 'collapsed junction table'] });
    expect(edgeTooltip(pagila, { kind: 'view', from: 'public.film_list', to: 'public.film', selfLoop: false }).lines).toEqual(['film_list reads from film']);
    expect(edgeTooltip(pagila, { kind: 'partition', from: 'public.payment_p2022_01', to: 'public.payment', selfLoop: false }).lines).toEqual(['payment_p2022_01 is a partition of payment']);
  });
});

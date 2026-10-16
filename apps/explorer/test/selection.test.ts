import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import { resolveSelection } from '../app/utils/selection';
const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/tiny.json'), 'utf8')));
describe('resolveSelection', () => {
  it('resolves table, column, rel: prefix, plain relationship id and null', () => {
    expect(resolveSelection(doc, 'app.users')?.kind).toBe('table');
    expect(resolveSelection(doc, 'app.tasks.assignee_id')?.kind).toBe('column');
    expect(resolveSelection(doc, 'rel:app.teams.teams_created_by_fk')?.kind).toBe('relationship');
    expect(resolveSelection(doc, 'app.teams.teams_created_by_fk')?.kind).toBe('relationship');
    expect(resolveSelection(doc, 'rel:app.users')).toBeNull();
    expect(resolveSelection(doc, null)).toBeNull();
  });
  it('rel: wins over a column with the same shape', () => {
    const rel = doc.analysis.relationships[0]!;
    const d = { ...doc, catalog: { ...doc.catalog, columns: [...doc.catalog.columns, { ...doc.catalog.columns[0]!, table: rel.id.slice(0, rel.id.lastIndexOf('.')), name: rel.id.slice(rel.id.lastIndexOf('.') + 1) }] } };
    expect(resolveSelection(d, 'rel:' + rel.id)?.kind).toBe('relationship');
  });
});

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import { tableDdl } from '../app/utils/ddl';
const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/tiny.json'), 'utf8')));
describe('tableDdl', () => {
  it('renders columns, PK, FKs and indexes', () => {
    const d = tableDdl(doc, 'app.projects');
    expect(d).toContain('CREATE TABLE app.projects (');
    expect(d).toContain('  budget numeric(12,2)');
    expect(d).toContain('  team_id integer NOT NULL');
    expect(d).toContain('PRIMARY KEY (id)');
    expect(d).toContain('ADD CONSTRAINT projects_parent_fk FOREIGN KEY (parent_id) REFERENCES app.projects (id)');
    expect(d).toContain('CREATE UNIQUE INDEX projects_team_name_idx');
  });
  it('returns an empty string for an unknown table', () => { expect(tableDdl(doc, 'nope.nope')).toBe(''); });
});

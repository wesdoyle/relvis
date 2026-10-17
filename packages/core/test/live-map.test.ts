import { describe, it, expect } from 'vitest';
import { mapColumn } from '../src/extract/live/map.ts';

const row = { schema: 's', table: 't', ordinal: 2, name: 'd', type: 'integer', nullable: true, default: '(id * 2)', identity: null, comment: null };

describe('mapColumn', () => {
  it.each([['s', 'stored'], ['v', 'virtual (PostgreSQL 18)']])('attgenerated %s (%s) is a generated column with no default', (attgenerated) => {
    expect(mapColumn({ ...row, attgenerated }, new Map())).toMatchObject({ generated: '(id * 2)', default: null });
  });
  it('a plain column keeps its default', () => {
    expect(mapColumn({ ...row, attgenerated: '' }, new Map([['s.t.d', 's.t_d_seq']]))).toMatchObject({ table: 's.t', generated: null, default: '(id * 2)', sequence: 's.t_d_seq' });
  });
});

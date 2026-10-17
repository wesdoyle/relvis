// The live server's document, against a throwaway local container (never a remote instance).
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dockerAvailable, usePostgres } from '../../../packages/core/test/helpers/docker-pg';
import { loadLiveDocument } from '../server/utils/liveDocument';

const tiny = fileURLToPath(new URL('../../../packages/core/fixtures/tiny-schema.sql', import.meta.url));

describe.skipIf(!dockerAvailable())('loadLiveDocument', () => {
  const pg = usePostgres();
  it('collects usage statistics, so the Cleanup lens has usage findings', async () => {
    const doc = await loadLiveDocument(pg.database([tiny]), () => {});
    expect(doc.stats).toBeDefined();
    expect(doc.stats!.context.inRecovery).toBe(false);
    expect(Object.keys(doc.stats!.tables).length).toBeGreaterThan(0);
    expect(doc.analysis.cleanupThresholds).toEqual({ unusedDays: 90, minWindowDays: 30, largeIndexBytes: 104_857_600 });
  });
  it('a denied stats query becomes a warning, not a failed request', async () => {
    const url = pg.database([tiny, `
      create role flowerd_nostat login password 'nostat';
      grant usage on schema app to flowerd_nostat;
      revoke execute on function pg_relation_size(regclass) from public;
    `], 'nostat');
    const doc = await loadLiveDocument(url.replace(/\/\/[^@]+@/, '//flowerd_nostat:nostat@'), () => {});
    expect(doc.stats).toBeDefined();
    expect(doc.catalog.extraction.warnings.some((w) => w.code === 'stats_query_denied')).toBe(true);
  });
});

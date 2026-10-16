// Hosted-database behaviour against a local TLS-only container. Never a remote instance.
import { describe, it, expect, beforeAll } from 'vitest';
import { fileURLToPath } from 'node:url';
import { extractLive, LiveExtractError } from '../src/extract/live/index.ts';
import { checkConnection } from '../src/extract/live/check.ts';
import { ConnectionConfigError } from '../src/extract/live/connection.ts';
import { buildDocumentFromCatalog } from '../src/analyze/index.ts';
import { dockerAvailable, useTlsPostgres } from './helpers/docker-pg.ts';

const tiny = fileURLToPath(new URL('../fixtures/tiny-schema.sql', import.meta.url));
const extra = fileURLToPath(new URL('../fixtures/tiny-extra-schema.sql', import.meta.url));
const RO_PW = 'Ro-s3cret-PW-7731';
const env = { PGPASSFILE: '/nonexistent/flowerd-test-pgpass' };

describe.skipIf(!dockerAvailable())('hosted connections (TLS-only container)', () => {
  const pg = useTlsPostgres();
  const db = 'hosted';
  const ro = (o: Record<string, unknown> = {}) => ({ host: 'localhost', port: pg.port, database: db, user: 'flowerd_ro', password: RO_PW, sslmode: 'verify-full' as const, sslrootcert: pg.caFile, ...o });
  const su = (o: Record<string, unknown> = {}) => ({ ...ro(), user: 'postgres', password: 'pw', ...o });
  const failure = async (p: Promise<unknown>) => {
    const e = await p.then(() => { throw new Error('expected a failure'); }, (x: unknown) => x);
    return e as LiveExtractError;
  };

  beforeAll(() => {
    pg.database([tiny, extra], db);
    pg.sql(db, `
      CREATE ROLE flowerd_ro LOGIN PASSWORD '${RO_PW}';
      ALTER ROLE flowerd_ro SET default_transaction_read_only = on;
      REVOKE CONNECT ON DATABASE ${db} FROM PUBLIC;
      GRANT CONNECT ON DATABASE ${db} TO flowerd_ro;
      GRANT USAGE ON SCHEMA app TO flowerd_ro;
      GRANT SELECT ON app.users, app.teams TO flowerd_ro;
      CREATE ROLE flowerd_noconnect LOGIN PASSWORD '${RO_PW}';
      -- A hardened instance: view dependencies and relation sizes are not readable by ordinary roles.
      REVOKE SELECT ON pg_catalog.pg_rewrite FROM PUBLIC;
      REVOKE EXECUTE ON FUNCTION pg_catalog.pg_total_relation_size(regclass) FROM PUBLIC;
    `);
  });

  it('verify-full with the right CA succeeds and the limited role degrades with warnings', async () => {
    const c = await extractLive(ro(), { env });
    expect(c.tables.length).toBe(18);
    expect(c.constraints.some((k) => k.kind === 'foreign')).toBe(true);
    const denied = c.extraction.warnings.filter((w) => w.code === 'catalog_query_denied');
    expect(denied.map((w) => w.message).join('\n')).toMatch(/Could not read view dependencies: permission denied for table pg_rewrite\. The diagram may be missing/);
    expect(denied.map((w) => w.message).join('\n')).toMatch(/Could not read table sizes: permission denied for function pg_total_relation_size/);
    expect(c.viewDependencies).toEqual([]);
    expect(c.tables.every((t) => t.sizeBytes === null)).toBe(true);
    expect(JSON.stringify(c)).not.toContain(RO_PW);
  });

  it('the superuser reads everything, and the document names the database only', async () => {
    const c = await extractLive(su(), { env });
    expect(c.extraction.warnings.filter((w) => w.code !== 'fk_target_excluded')).toEqual([]);
    expect(c.tables.find((t) => t.id === 'app.users')?.sizeBytes).toBeGreaterThan(0);
    expect(c.viewDependencies.length).toBeGreaterThan(0);
    const doc = buildDocumentFromCatalog(c);
    expect(Object.keys(doc.catalog.database).sort()).toEqual(['extractedAt', 'fingerprint', 'name', 'serverVersion', 'source']);
    expect(doc.catalog.database.name).toBe(db);
    const json = JSON.stringify(doc);
    for (const s of ['localhost', '127.0.0.1', 'postgres://', 'pw@', 'flowerd_ro']) expect(json).not.toContain(s);
  });

  it('verify-full on an address the certificate does not name fails with the host-name hint', async () => {
    const e = await failure(extractLive(ro({ host: '127.0.0.1' }), { env }));
    expect(e).toBeInstanceOf(LiveExtractError);
    expect(e.hint).toMatch(/does not name 127\.0\.0\.1/);
  });

  it('verify-ca checks the chain but not the host name', async () => {
    const r = await checkConnection(ro({ host: '127.0.0.1', sslmode: 'verify-ca' }), { env });
    expect(r.tls).toMatchObject({ inUse: true, verified: 'certificate' });
  });

  it('verify-full with the wrong CA fails with the certificate hint', async () => {
    const e = await failure(extractLive(ro({ sslrootcert: pg.wrongCaFile }), { env }));
    expect(e.hint).toMatch(/--sslrootcert/);
    expect(e.message).not.toContain(RO_PW);
  });

  it('require succeeds without a CA', async () => {
    const r = await checkConnection(ro({ host: '127.0.0.1', sslmode: 'require', sslrootcert: undefined }), { env });
    expect(r.tls).toMatchObject({ inUse: true, verified: false });
  });

  it('disable against a TLS-only server fails with the SSL hint', async () => {
    const e = await failure(extractLive(ro({ host: '127.0.0.1', sslmode: 'disable' }), { env }));
    expect(e.hint).toMatch(/requires SSL or your IP isn't allowed/);
  });

  it('a wrong password fails with the authentication hint and no password in the message', async () => {
    const e = await failure(extractLive(ro({ password: 'Wrong-PW-123' }), { env }));
    expect(e.hint).toMatch(/authentication failed/);
    expect(e.message).not.toContain('Wrong-PW-123');
  });

  it('a role without CONNECT gets the CONNECT hint', async () => {
    const e = await failure(extractLive(ro({ user: 'flowerd_noconnect' }), { env }));
    expect(e.hint).toMatch(/GRANT CONNECT ON DATABASE hosted/);
  });

  it('a missing CA file fails before connecting', async () => {
    await expect(extractLive(ro({ sslrootcert: '/nonexistent/ca.pem' }), { env })).rejects.toBeInstanceOf(ConnectionConfigError);
  });

  it('connection strings work: JDBC URL and libpq keywords', async () => {
    const jdbc = await extractLive(`jdbc:postgresql://localhost:${pg.port}/${db}?user=flowerd_ro&password=${RO_PW}&sslmode=verify-full&sslrootcert=${pg.caFile}`, { env });
    expect(jdbc.tables.length).toBe(18);
    const kw = await extractLive(`host=localhost port=${pg.port} dbname=${db} user=flowerd_ro password='${RO_PW}' sslmode=verify-full sslrootcert='${pg.caFile}'`, { env });
    expect(kw.tables.length).toBe(18);
  });

  it('PG* environment variables', async () => {
    const c = await extractLive({}, { env: { ...env, PGHOST: 'localhost', PGPORT: String(pg.port), PGDATABASE: db, PGUSER: 'flowerd_ro', PGPASSWORD: RO_PW, PGSSLMODE: 'verify-full', PGSSLROOTCERT: pg.caFile } });
    expect(c.tables.length).toBe(18);
  });

  it('check reports the read-only role: verified TLS, read-only, no write access, denied catalog reads, session limits', async () => {
    const r = await checkConnection(ro(), { env });
    expect(r).toMatchObject({ database: db, currentUser: 'flowerd_ro', superuser: false, canWrite: false, roleReadOnly: true, sessionReadOnly: true });
    expect(r.serverVersion).toMatch(/^16\./);
    expect(r.tls).toMatchObject({ inUse: true, verified: 'certificate and host name' });
    expect(r.tls.protocol).toMatch(/^TLSv1\.[23]$/);
    expect(r.denied).toEqual(['view dependencies', 'table sizes']);
    expect(r.statsDenied).toEqual([]);
    expect(r.publicCreateSchemas).toEqual([]);
    expect(r.session).toEqual({ applicationName: 'flowerd', statementTimeout: '1min', lockTimeout: '5s', idleInTransactionSessionTimeout: '1min' });
  });

  it('check names schemas where PUBLIC holds CREATE (the pre-15 default for public)', async () => {
    pg.sql(db, 'GRANT CREATE ON SCHEMA public TO PUBLIC;');
    try {
      const r = await checkConnection(ro(), { env });
      expect(r).toMatchObject({ canWrite: true, writeAccess: ['CREATE on schema public'], publicCreateSchemas: ['public'] });
    } finally { pg.sql(db, 'REVOKE CREATE ON SCHEMA public FROM PUBLIC;'); }
  });

  it('check reports the superuser as able to write', async () => {
    const r = await checkConnection(su({ statementTimeoutSeconds: 30, applicationName: 'flowerd-check' }), { env });
    expect(r).toMatchObject({ currentUser: 'postgres', superuser: true, canWrite: true, roleReadOnly: false, denied: [] });
    expect(r.session).toMatchObject({ applicationName: 'flowerd-check', statementTimeout: '30s' });
  });
});

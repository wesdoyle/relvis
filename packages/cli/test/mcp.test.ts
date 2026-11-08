import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const bin = fileURLToPath(new URL('../bin/verdant.mjs', import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`../../core/fixtures/${name}.json`, import.meta.url));

/** The environment without anything that names a database or a document; NODE_ENV and TEST would change citty's logging. */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (k.startsWith('PG') || ['DATABASE_URL', 'VERDANT_SCHEMA', 'NODE_ENV', 'TEST'].includes(k)) continue;
    env[k] = v;
  }
  return env;
}

interface ToolResult { content: { type: string; text?: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean }

const TOOLS = ['overview', 'focus', 'path', 'search', 'findings'];

describe('verdant mcp', () => {
  // Resolved, because a spawned process reports paths with symlinks (macOS /var) resolved.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'verdant-mcp-')));
  const schema = join(dir, 'schema.json');
  let client: Client;
  let transport: StdioClientTransport;
  let stderr = '';
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => (await client.callTool({ name, arguments: args })) as ToolResult;
  const text = (r: ToolResult) => r.content[0]?.text ?? '';

  beforeAll(async () => {
    copyFileSync(fixture('tiny'), schema);
    transport = new StdioClientTransport({ command: 'node', args: [bin, 'mcp', '--schema', schema], env: cleanEnv(), stderr: 'pipe' });
    transport.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    client = new Client({ name: 'verdant-test', version: '0.0.0' });
    await client.connect(transport);
  });

  afterAll(async () => {
    const pid = transport.pid;
    await client.close();
    // The child exits once its stdin closes; give it a moment and confirm it is gone.
    const deadline = Date.now() + 3000;
    let alive = true;
    while (alive && Date.now() < deadline) {
      try { process.kill(pid!, 0); await new Promise((r) => setTimeout(r, 50)); } catch { alive = false; }
    }
    expect(alive, 'server process still running after the client closed').toBe(false);
  });

  it('lists exactly the five tools with the usage rule and typed inputs', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    const overview = tools.find((t) => t.name === 'overview')!;
    expect(overview.description).toContain('Call overview first');
    const focus = tools.find((t) => t.name === 'focus')!;
    const schemaProps = focus.inputSchema.properties as Record<string, unknown>;
    expect(Object.keys(schemaProps)).toEqual(expect.arrayContaining(['table', 'depth', 'budget']));
    expect(focus.inputSchema.required).toEqual(['table']);
    expect(focus.description).toContain('listed once, under the table that holds the foreign key');
  });

  it('focus returns Markdown text and the answer as structured content', async () => {
    const r = await call('focus', { table: 'app.users', depth: 2 });
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r).startsWith('# focus — tiny')).toBe(true);
    expect(r.structuredContent?.['query']).toEqual({ kind: 'focus', args: { table: 'app.users', depth: 2 } });
    expect(r.structuredContent?.['explorerUrl']).toBe('?view=focus&t=app.users&d=2');
  });

  it('answers the other four queries', async () => {
    const overview = await call('overview', { budget: 200 });
    expect(overview.isError, text(overview)).toBeFalsy();
    const tokens = overview.structuredContent?.['tokens'] as number;
    const omitted = overview.structuredContent?.['omitted'] as unknown[];
    expect(tokens <= 200 || omitted.length === 0).toBe(true);
    expect(text(await call('path', { from: 'app.tasks', to: 'app.teams' }))).toContain('(2 hops)');
    expect(text(await call('search', { query: 'email' }))).toContain('app.users.email');
    expect(text(await call('findings', { subject: 'app.users' }))).toContain('Findings for table app.users');
  });

  it('an unknown table is a tool error with the CLI text and the nearest matches', async () => {
    const r = await call('focus', { table: 'app.user' });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/unknown table "app\.user".*did you mean: app\.users/);
    // The same text the CLI prints for the same error.
    const cli = spawnSync('node', [bin, 'context', 'focus', 'app.user', '--schema', schema], { encoding: 'utf8', env: cleanEnv() });
    expect(cli.stderr.trim()).toBe(`error: ${text(r)}`);
  });

  it('rejects bad arguments and keeps serving', async () => {
    for (const [name, args] of [['focus', { table: 'app.users', depth: 4 }], ['overview', { budget: 0 }]] as const) {
      let rejected = false;
      try {
        const r = await call(name, args as Record<string, unknown>);
        rejected = r.isError === true;
      } catch (e) {
        // The SDK validates inputs before the handler runs and answers with a protocol error.
        rejected = true;
        expect((e as Error).message).toMatch(/Invalid arguments|validation/i);
      }
      expect(rejected, `${name} accepted ${JSON.stringify(args)}`).toBe(true);
    }
    const r = await call('overview', {});
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r).startsWith('# overview — tiny')).toBe(true);
  });

  it('reloads a rewritten document and keeps the previous one when the new file is broken', async () => {
    // An atomic replacement, as writeDocument does it, so the watcher only ever sees whole files.
    const tmp = `${schema}.tmp-test`;
    copyFileSync(fixture('pagila'), tmp);
    renameSync(tmp, schema);
    const deadline = Date.now() + 3000;
    let current = '';
    while (Date.now() < deadline) {
      current = text(await call('overview', {}));
      if (current.startsWith('# overview — pagila')) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(current.startsWith('# overview — pagila'), current.slice(0, 80)).toBe(true);
    expect(stderr).toMatch(/reloaded .*schema\.json \(pagila\)/);

    writeFileSync(schema, '{ not json');
    const failed = Date.now() + 3000;
    while (Date.now() < failed && !stderr.includes('kept the previous document')) await new Promise((r) => setTimeout(r, 100));
    expect(stderr).toContain('kept the previous document; reload failed:');
    expect(text(await call('overview', {})).startsWith('# overview — pagila')).toBe(true);
  });

  it('writes its own messages to stderr only', () => {
    // Stray stdout bytes would have broken the transport before any of the calls above succeeded.
    expect(stderr).toContain(`serving tiny from ${schema}`);
    expect(stderr).not.toContain('"catalog"');
  });
});

describe('verdant mcp argument validation', () => {
  const env = cleanEnv();
  it('rejects --stale-days 0 before serving', () => {
    const r = spawnSync('node', [bin, 'mcp', '--schema', fixture('tiny'), '--stale-days', '0'], { encoding: 'utf8', env, input: '' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('invalid --stale-days "0"');
    expect(r.stdout).toBe('');
  });
  it('rejects --password before serving', () => {
    const r = spawnSync('node', [bin, 'mcp', '--schema', fixture('tiny'), '--password', 'x'], { encoding: 'utf8', env, input: '' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('there is no --password flag');
    expect(r.stdout).toBe('');
  });
});

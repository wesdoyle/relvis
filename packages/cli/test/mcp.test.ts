import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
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
  // A copy of everything the server writes to stdout: the SDK drops a line that is not JSON and reports it through
  // onerror, so the copy is what shows a stray byte, and the error list what the client made of it.
  const stdoutCopy = join(dir, 'stdout.log');
  let client: Client;
  let transport: StdioClientTransport;
  let stderr = '';
  const errors: Error[] = [];
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => (await client.callTool({ name, arguments: args })) as ToolResult;
  const text = (r: ToolResult) => r.content[0]?.text ?? '';

  beforeAll(async () => {
    copyFileSync(fixture('tiny'), schema);
    // The server runs under a shell that tees its stdout; its stdin is the pipeline's, so closing the client still
    // closes the server's stdin, and the shell exits once the server and tee have.
    transport = new StdioClientTransport({ command: 'sh', args: ['-c', 'node "$0" mcp --schema "$1" | tee "$2"', bin, schema, stdoutCopy], env: cleanEnv(), stderr: 'pipe' });
    transport.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    client = new Client({ name: 'verdant-test', version: '0.0.0' });
    client.onerror = (e) => { errors.push(e); };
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
    expect(errors, 'the client reported protocol errors').toEqual([]);
    // Every stdout line is a protocol message.
    const lines = readFileSync(stdoutCopy, 'utf8').split('\n').filter(Boolean);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(() => JSON.parse(line), `stdout line is not JSON: ${line.slice(0, 80)}`).not.toThrow();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists exactly the five tools with the usage rule and typed inputs', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    const overview = tools.find((t) => t.name === 'overview')!;
    expect(overview.description).toContain('Call overview first');
    expect(overview.description).toContain("The --budget N in that footer is this tool's budget argument.");
    const focus = tools.find((t) => t.name === 'focus')!;
    const schemaProps = focus.inputSchema.properties as Record<string, unknown>;
    expect(Object.keys(schemaProps)).toEqual(expect.arrayContaining(['table', 'depth', 'budget']));
    expect(focus.inputSchema.required).toEqual(['table']);
    expect(focus.description).toContain('listed once: under the table that holds the foreign key, or under the target when the focus table holds it');
  });

  it('focus returns Markdown text and the answer as structured content', async () => {
    const r = await call('focus', { table: 'app.users', depth: 2 });
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r).startsWith('# focus — tiny')).toBe(true);
    expect(r.structuredContent?.['query']).toEqual({ kind: 'focus', args: { table: 'app.users', depth: 2 } });
    expect(r.structuredContent?.['explorerUrl']).toBe('?view=focus&t=app.users&d=2&views=1');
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
    // The SDK validates inputs before the handler runs and returns the failure as an error result, not a protocol error.
    for (const [name, args] of [['focus', { table: 'app.users', depth: 4 }], ['overview', { budget: 0 }]] as const) {
      const r = await call(name, args as Record<string, unknown>);
      expect(r.isError, `${name} accepted ${JSON.stringify(args)}`).toBe(true);
      expect(text(r)).toMatch(/Invalid arguments for tool/);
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

  it('falls back to polling when the file disappears and picks up its replacement', async () => {
    // fs.watch cannot be re-armed on a missing path, so the reload after the delete switches the holder to watchFile.
    unlinkSync(schema);
    const polling = `polling ${schema} for changes`;
    const gone = Date.now() + 3000;
    while (Date.now() < gone && !stderr.includes(polling)) await new Promise((r) => setTimeout(r, 100));
    expect(stderr).toContain('reload failed: cannot read');
    expect(stderr).toContain(polling);
    // The previous document (pagila) is still served; tiny makes the pickup observable.
    const tmp = `${schema}.tmp-test`;
    copyFileSync(fixture('tiny'), tmp);
    renameSync(tmp, schema);
    const deadline = Date.now() + 3000;
    let current = '';
    while (Date.now() < deadline) {
      current = text(await call('overview', {}));
      if (current.startsWith('# overview — tiny')) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(current.startsWith('# overview — tiny'), current.slice(0, 80)).toBe(true);
  });

  it('writes its own messages to stderr only', () => {
    // A stray stdout line would not have broken the calls above: the SDK drops a line that is not JSON and calls
    // onerror. The error list and the stdout copy, both checked in afterAll, are what catch it.
    expect(stderr).toContain(`serving tiny from ${schema}`);
    expect(stderr).not.toContain('"catalog"');
  });
});

describe('verdant mcp process lifetime', () => {
  const env = cleanEnv();
  const jsonrpc = (o: Record<string, unknown>) => JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n';

  it('exits 0 on its own when stdin closes, after the handlers are in place by the serving line', async () => {
    const child = spawn('node', [bin, 'mcp', '--schema', fixture('tiny')], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    const exited = new Promise<{ code: number | null; signal: string | null }>((r) => child.on('exit', (code, signal) => r({ code, signal })));
    child.stdin.write(jsonrpc({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '0' } } }));
    child.stdin.write(jsonrpc({ method: 'notifications/initialized' }));
    child.stdin.write(jsonrpc({ id: 2, method: 'tools/list', params: {} }));
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !out.includes('"id":2')) await new Promise((r) => setTimeout(r, 25));
    expect(out).toContain('"id":2');
    expect(err).toContain('serving tiny from');
    const ended = Date.now();
    child.stdin.end();
    const result = await Promise.race([exited, new Promise<null>((r) => setTimeout(() => r(null), 1000))]);
    if (result === null) child.kill('SIGKILL');
    expect(result, 'server did not exit within 1 s of stdin closing').not.toBeNull();
    expect(result).toEqual({ code: 0, signal: null });
    expect(Date.now() - ended).toBeLessThan(1000);
    // Every stdout line is a protocol message.
    for (const line of out.split('\n').filter(Boolean)) expect(() => JSON.parse(line)).not.toThrow();
  });

  it('exits 1 for a document that does not parse, as context does', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'verdant-mcp-bad-')));
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{ not json');
    const r = spawnSync('node', [bin, 'mcp', '--schema', bad], { encoding: 'utf8', env, input: '' });
    rmSync(dir, { recursive: true, force: true });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`cannot read ${bad}`);
    expect(r.stdout).toBe('');
  });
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

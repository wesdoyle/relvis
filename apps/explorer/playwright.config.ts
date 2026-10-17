import { spawnSync } from 'node:child_process';
import { defineConfig } from '@playwright/test';

// One static server for both fixture sites (e2e-sites/pagila, e2e-sites/synthetic), so each is hosted under a subpath.
// The port is free-at-start and chosen once by the runner; workers re-read this file and inherit it from the env.
if (!process.env['VERDANT_E2E_PORT']) {
  const probe = "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})";
  process.env['VERDANT_E2E_PORT'] = spawnSync(process.execPath, ['-e', probe], { encoding: 'utf8' }).stdout.trim();
}
const port = Number(process.env['VERDANT_E2E_PORT']);

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  retries: 0,
  // Performance budgets are measured one test at a time, so parallel tests do not compete for the CPU.
  workers: 1,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: `http://127.0.0.1:${port}`, viewport: { width: 1440, height: 900 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { command: `sirv e2e-sites --host 127.0.0.1 --port ${port} --quiet`, url: `http://127.0.0.1:${port}/pagila/`, reuseExistingServer: false },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});

import { defineConfig } from 'vitest/config';
// Docker-backed suites must not race each other.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], testTimeout: 120_000, fileParallelism: false } });

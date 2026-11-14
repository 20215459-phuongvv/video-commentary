import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * TEST_DATABASE_URL points every test file at ONE real Postgres database, and db/testing.ts truncates
 * all tables before each test, so files must run one at a time there. pglite runs (the default) give
 * each file its own in-memory database and stay parallel.
 */
export const realPostgresRun = (env: Record<string, string | undefined> = process.env): boolean => Boolean(env.TEST_DATABASE_URL);

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
  test: {
    include: ['e2e/**/*.test.ts', 'scripts/**/*.test.ts', 'db/**/*.test.ts', 'lib/**/*.test.ts', 'tests/**/*.test.ts', 'components/**/*.test.{ts,tsx}', 'hooks/**/*.test.{ts,tsx}', 'app/**/*.test.{ts,tsx}'],
    globals: true,
    testTimeout: 30000,
    hookTimeout: 120000,
    fileParallelism: !realPostgresRun(),
  },
});

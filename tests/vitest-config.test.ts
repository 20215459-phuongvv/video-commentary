import { describe, expect, it } from 'vitest';
import config, { realPostgresRun } from '../vitest.config';

describe('vitest config', () => {
  it('serializes test files only for real-Postgres runs (TEST_DATABASE_URL shares one database)', () => {
    expect(realPostgresRun({ TEST_DATABASE_URL: 'postgres://u@h/db' })).toBe(true);
    expect(realPostgresRun({ TEST_DATABASE_URL: '' })).toBe(false);
    expect(realPostgresRun({})).toBe(false);
  });
  it('the resolved config follows the current environment', () => {
    expect((config as any).test.fileParallelism).toBe(!process.env.TEST_DATABASE_URL);
  });
});

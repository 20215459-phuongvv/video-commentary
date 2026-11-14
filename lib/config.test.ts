import { describe, it, expect, afterEach } from 'vitest';
import { getConfig } from './config';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost/db',
  KEY_ENCRYPTION_SECRET: 'k',
  SESSION_SECRET: 's',
};

describe('getConfig', () => {
  afterEach(() => {
    delete process.env.MODE;
  });

  it('rejects unknown MODE', () => {
    expect(() => getConfig({ ...base, MODE: 'foo' })).toThrow();
  });

  it('unset MODE throws (no silent default)', () => {
    expect(() => getConfig({ ...base })).toThrow(/MODE/);
  });

  it('production requires google client id and secret', () => {
    const long = { SESSION_SECRET: 'x'.repeat(32), KEY_ENCRYPTION_SECRET: 'y'.repeat(32) };
    expect(() => getConfig({ ...base, ...long, MODE: 'production' })).toThrow(/GOOGLE/);
    expect(() =>
      getConfig({ ...base, ...long, MODE: 'production', GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b' }),
    ).not.toThrow();
  });

  it('production rejects SESSION_SECRET shorter than 32 chars', () => {
    const g = { MODE: 'production', GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', KEY_ENCRYPTION_SECRET: 'y'.repeat(32) };
    expect(() => getConfig({ ...base, ...g, SESSION_SECRET: 'x'.repeat(31) })).toThrow(/SESSION_SECRET/);
    expect(() => getConfig({ ...base, ...g, SESSION_SECRET: 'x'.repeat(32) })).not.toThrow();
  });

  it('production rejects KEY_ENCRYPTION_SECRET shorter than 32 chars', () => {
    const g = { MODE: 'production', GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', SESSION_SECRET: 'x'.repeat(32) };
    expect(() => getConfig({ ...base, ...g, KEY_ENCRYPTION_SECRET: 'x'.repeat(31) })).toThrow(/KEY_ENCRYPTION_SECRET/);
    expect(() => getConfig({ ...base, ...g, KEY_ENCRYPTION_SECRET: 'x'.repeat(32) })).not.toThrow();
  });

  it('test mode accepts a short KEY_ENCRYPTION_SECRET', () => {
    expect(() => getConfig({ ...base, MODE: 'test', KEY_ENCRYPTION_SECRET: 'k' })).not.toThrow();
  });

  it('test mode accepts a short SESSION_SECRET', () => {
    expect(() => getConfig({ ...base, MODE: 'test', SESSION_SECRET: 's' })).not.toThrow();
  });

  it('applies defaults in test mode', () => {
    const c = getConfig({ ...base, MODE: 'test' });
    expect(c.dataDir).toBe('./data');
    expect(c.dbDriver).toBe('pg');
  });

  describe('APP_URL', () => {
    it('is optional and treated as unset when empty', () => {
      expect(getConfig({ ...base, MODE: 'test' }).appUrl).toBeUndefined();
      expect(getConfig({ ...base, MODE: 'test', APP_URL: '' }).appUrl).toBeUndefined();
    });
    it('accepts an http(s) origin and normalizes one trailing slash', () => {
      expect(getConfig({ ...base, MODE: 'test', APP_URL: 'https://app.example.com' }).appUrl).toBe('https://app.example.com');
      expect(getConfig({ ...base, MODE: 'test', APP_URL: 'http://localhost:3000/' }).appUrl).toBe('http://localhost:3000');
    });
    it.each(['ftp://x.com', 'app.example.com', 'https://x.com/app', 'https://x.com?a=1', 'https://u:p@x.com'])('rejects %s', (v) => {
      expect(() => getConfig({ ...base, MODE: 'test', APP_URL: v })).toThrow(/APP_URL/);
    });
  });
});

describe('MODE=test warning', () => {
  it('warns exactly once per process, only for MODE=test', async () => {
    const { warnIfTestMode, resetTestModeWarningForTests } = await import('./config');
    resetTestModeWarningForTests();
    const log: string[] = [];
    warnIfTestMode('production', (m) => log.push(m));
    expect(log).toEqual([]);
    warnIfTestMode('test', (m) => log.push(m));
    warnIfTestMode('test', (m) => log.push(m));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(/MODE=test/);
    expect(log[0]).toMatch(/localhost/);
  });
});

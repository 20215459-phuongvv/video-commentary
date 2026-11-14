import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, createTestDb, resetDb } from '@/db/testing';
import { query } from '@/db/client';

beforeAll(async () => { await createTestDb(); });
afterAll(async () => { await closeDb(); });
beforeEach(async () => {
  await resetDb();
  Object.assign(process.env, { MODE: 'production', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', SESSION_SECRET: 'test-secret-0123456789-0123456789-abcdef', KEY_ENCRYPTION_SECRET: 'k'.repeat(32), DATABASE_URL: 'postgres://unused' });
});

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? routeFiles(p) : n === 'route.ts' ? [p] : [];
  });
}
const root = path.resolve(__dirname);
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const files = routeFiles(root);

describe('admin route authorization', () => {
  it('finds the admin route files', () => {
    expect(files.length).toBeGreaterThanOrEqual(6);
  });
  it.each(files.map((f) => [path.relative(root, f), f]))('non-admin gets 403 on every admin route: %s', async (_n, file) => {
    await query("INSERT INTO allowed_emails (email, role, added_by) VALUES ('u@x.io','user','t')");
    const { SESSION_COOKIE, signSession } = await import('@/lib/auth/session');
    const cookie = `${SESSION_COOKIE}=${await signSession('u@x.io')}`;
    const mod = (await import(/* @vite-ignore */ file)) as Record<string, unknown>;
    const handlers = METHODS.filter((m) => typeof mod[m] === 'function');
    expect(handlers.length).toBeGreaterThan(0);
    for (const m of handlers) {
      const ctx = { params: { id: '1', email: 'a%40x.io' } };
      const authed = await (mod[m] as any)(new Request('http://x/api/admin/t', { method: m, headers: { cookie, 'content-type': 'application/json' }, body: m === 'GET' ? undefined : '{}' }), ctx);
      expect(authed.status, `${m} ${file} as user`).toBe(403);
      const anon = await (mod[m] as any)(new Request('http://x/api/admin/t', { method: m, headers: { 'content-type': 'application/json' }, body: m === 'GET' ? undefined : '{}' }), ctx);
      expect([401, 403], `${m} ${file} anonymous`).toContain(anon.status);
    }
  });
});

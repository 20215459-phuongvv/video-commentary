import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { applySegmentOp, testHooks } from './apply';

beforeAll(async () => {
  await createTestDb();
});
afterAll(async () => {
  await closeDb();
});
beforeEach(async () => {
  await resetDb();
  process.env.DATABASE_URL = 'postgres://unused';
});

describe('applySegmentOp write strategy', () => {
  it('does not clobber text of segments the op did not change, even if it changed after the read', async () => {
    const { upsertUser } = await import('@/lib/auth/provider');
    process.env.MODE = 'test';
    process.env.SESSION_SECRET = 'test-secret-0123456789-0123456789-abcdef';
    process.env.KEY_ENCRYPTION_SECRET = 'k'.repeat(32);
    const u = await upsertUser('test-admin@local', 'admin', 'Test Admin');
    const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode, duration_sec) VALUES ($1,'t','raw',100) RETURNING id", [u.id]);
    const pid = Number(p.id);
    for (let i = 0; i < 3; i++) await query('INSERT INTO segments (project_id, idx, start_sec, end_sec, description) VALUES ($1,$2,$3,$4,$5)', [pid, i + 1, i * 10, (i + 1) * 10, 'old']);
    testHooks.afterRead = async (q) => {
      // Simulates a description save committing between the op's read and its write.
      await q("UPDATE segments SET description = 'EDITED', description_edited = true, stale = false WHERE project_id = $1 AND idx = 1", [pid]);
    };
    try {
      await applySegmentOp(pid, { op: 'setStart', idx: 3, startSec: 25, expect: { startSec: 20, endSec: 30 } });
    } finally {
      testHooks.afterRead = undefined;
    }
    const [r] = await query<{ description: string; description_edited: boolean }>('SELECT description, description_edited FROM segments WHERE project_id = $1 AND idx = 1', [pid]);
    expect(r).toEqual({ description: 'EDITED', description_edited: true });
  });
});

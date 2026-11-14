import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { parseArgs, runCleanup } from './cleanup';

let data: string;
let outside: string;
const exists = (p: string) => stat(p).then(() => true, () => false);

beforeAll(() => createTestDb());
afterAll(() => closeDb());
beforeEach(async () => {
  await resetDb();
  data = await mkdtemp(path.join(tmpdir(), 'vc-clean-data-'));
  outside = await mkdtemp(path.join(tmpdir(), 'vc-clean-out-'));
  process.env.MODE = 'test';
  process.env.DATABASE_URL = 'postgres://unused';
  process.env.SESSION_SECRET = 's';
  process.env.KEY_ENCRYPTION_SECRET = 'k';
  process.env.DATA_DIR = data;
  await query("INSERT INTO users (email, name, role) VALUES ('a@x.com', 'A', 'admin')");
});

async function project(ageDays: number, files = ['source.mp4', 'proxy.mp4', 'numbered.mp4']): Promise<number> {
  const rows = await query<{ id: number | string }>(
    `INSERT INTO projects (owner_id, title, mode, status, updated_at) VALUES ((SELECT id FROM users LIMIT 1), 't', 'raw', 'ready_for_edit', now() - make_interval(days => $1)) RETURNING id`,
    [ageDays],
  );
  const id = Number(rows[0].id);
  const dir = path.join(data, String(id));
  await mkdir(path.join(dir, 'chunks'), { recursive: true });
  for (const f of files) await writeFile(path.join(dir, f), 'x'.repeat(100));
  await writeFile(path.join(dir, 'chunks', '0'), 'c'.repeat(50));
  await writeFile(path.join(dir, 'proxy.mp4.tmp'), 'tmp');
  await query('UPDATE projects SET source_path = $2, proxy_path = $3, numbered_path = $4 WHERE id = $1', [
    id,
    path.join(dir, 'source.mp4'),
    path.join(dir, 'proxy.mp4'),
    path.join(dir, 'numbered.mp4'),
  ]);
  return id;
}

describe('parseArgs', () => {
  it('requires --days as an integer >= 1', () => {
    expect(() => parseArgs([])).toThrow(/--days/);
    for (const v of ['0', '-1', '1.5', 'abc', '']) expect(() => parseArgs(['--days', v])).toThrow(/--days/);
    expect(parseArgs(['--days', '30'])).toEqual({ days: 30, yes: false });
    expect(parseArgs(['--days', '7', '--yes'])).toEqual({ days: 7, yes: true });
    expect(() => parseArgs(['--days', '7', '--bogus'])).toThrow(/Unknown/);
  });
});

describe('runCleanup', () => {
  it('dry-run (default) deletes nothing and reports what it would delete', async () => {
    const old = await project(40);
    const rep = await runCleanup({ days: 30, yes: false });
    expect(rep.dryRun).toBe(true);
    expect(rep.projects).toBe(1);
    expect(rep.files).toBeGreaterThanOrEqual(4);
    expect(rep.bytes).toBeGreaterThanOrEqual(300);
    expect(await exists(path.join(data, String(old), 'source.mp4'))).toBe(true);
    expect(await exists(path.join(data, String(old), 'chunks'))).toBe(true);
    const row = (await query<{ source_path: string | null }>('SELECT source_path FROM projects WHERE id = $1', [old]))[0];
    expect(row.source_path).not.toBeNull();
  });

  it('--yes deletes only old projects files, nulls paths, keeps rows', async () => {
    const old = await project(40);
    const fresh = await project(5);
    const rep = await runCleanup({ days: 30, yes: true });
    expect(rep).toMatchObject({ dryRun: false, projects: 1, refused: 0 });
    const od = path.join(data, String(old));
    expect(await readdir(od)).toEqual([]);
    expect(await exists(path.join(data, String(fresh), 'source.mp4'))).toBe(true);
    const rows = await query<{ id: number | string; source_path: string | null; proxy_path: string | null; numbered_path: string | null }>(
      'SELECT id, source_path, proxy_path, numbered_path FROM projects ORDER BY id',
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ source_path: null, proxy_path: null, numbered_path: null });
    expect(rows[1].source_path).not.toBeNull();
  });

  it('never touches paths outside DATA_DIR recorded in the database', async () => {
    const id = await project(40);
    const victim = path.join(outside, 'precious.mp4');
    await writeFile(victim, 'keep');
    await query('UPDATE projects SET source_path = $2 WHERE id = $1', [id, victim]);
    await runCleanup({ days: 30, yes: true });
    expect(await exists(victim)).toBe(true);
  });

  it('refuses a project directory that is a symlink out of DATA_DIR', async () => {
    const id = await project(40, []);
    await rm(path.join(data, String(id)), { recursive: true });
    await writeFile(path.join(outside, 'source.mp4'), 'keep');
    await symlink(outside, path.join(data, String(id)));
    const rep = await runCleanup({ days: 30, yes: true });
    expect(rep.refused).toBe(1);
    expect(rep.projects).toBe(0);
    expect(await exists(path.join(outside, 'source.mp4'))).toBe(true);
    const row = (await query<{ source_path: string | null }>('SELECT source_path FROM projects WHERE id = $1', [id]))[0];
    expect(row.source_path).not.toBeNull();
  });

  it('refuses symlinked entries inside a project dir without following them', async () => {
    const id = await project(40, ['proxy.mp4']);
    const victim = path.join(outside, 'v.mp4');
    await writeFile(victim, 'keep');
    await symlink(victim, path.join(data, String(id), 'source.mp4'));
    const rep = await runCleanup({ days: 30, yes: true });
    expect(rep.refused).toBe(1);
    expect(await exists(victim)).toBe(true);
    expect(await exists(path.join(data, String(id), 'proxy.mp4'))).toBe(false);
  });

  it('skips projects with queued or running jobs', async () => {
    const id = await project(40);
    await query("INSERT INTO jobs (type, project_id, status) VALUES ('burn_in', $1, 'running')", [id]);
    const rep = await runCleanup({ days: 30, yes: true });
    expect(rep.projects).toBe(0);
    expect(await exists(path.join(data, String(id), 'source.mp4'))).toBe(true);
  });
});

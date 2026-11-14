import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeDb, createTestDb, resetDb } from '@/db/testing';
import { query } from '@/db/client';
import { ffmpegBin } from '@/lib/ffmpeg/binaries';
import { clearHandlers, enqueue, registerHandler } from '@/lib/jobs/queue';
import { processOne } from '@/lib/jobs/worker';
import { burnInHandler } from './burnIn';
import { setSetting } from '@/lib/settings';

let dataDir: string;
beforeAll(async () => {
  await createTestDb();
  dataDir = mkdtempSync(path.join(tmpdir(), 'burnin-handler-'));
});
afterAll(async () => {
  await closeDb();
  rmSync(dataDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetDb();
  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(dataDir);
  clearHandlers();
  registerHandler('burn_in', burnInHandler);
  Object.assign(process.env, { MODE: 'test', DATABASE_URL: 'x', SESSION_SECRET: 's', KEY_ENCRYPTION_SECRET: 'k', DATA_DIR: dataDir });
});

async function project(opts: { source: 'ok' | 'none' | 'broken'; segs: boolean }) {
  const [u] = await query<{ id: number }>("INSERT INTO users (email, name, role) VALUES ($1,'A','user') RETURNING id", [`u${Math.random()}@x`]);
  const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode, status) VALUES ($1,'t','raw','ready_for_edit') RETURNING id", [u.id]);
  const id = Number(p.id);
  const dir = path.join(dataDir, String(id));
  mkdirSync(dir, { recursive: true });
  const src = path.join(dir, 'source.mp4');
  if (opts.source === 'ok') spawnSync(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', 'color=c=blue:size=320x240:rate=10:duration=4', '-pix_fmt', 'yuv420p', src]);
  if (opts.source !== 'none') await query('UPDATE projects SET source_path = $2 WHERE id = $1', [id, src]);
  if (opts.segs) {
    await query('INSERT INTO segments (project_id, idx, start_sec, end_sec) VALUES ($1,1,0,2),($1,2,2,4)', [id]);
  }
  return { id, dir };
}
const job = async (id: number) => (await query<any>('SELECT status, error FROM jobs WHERE project_id=$1', [id]))[0];

describe('burn_in handler', () => {
  it('an out-of-range stored burnInSeconds falls back to the default instead of failing the job', async () => {
    await setSetting('burnInSeconds', -5);
    const { id } = await project({ source: 'ok', segs: true });
    await enqueue('burn_in', id, {});
    await processOne();
    expect((await job(id)).status).toBe('done');
  });
  it('renders numbered.mp4, sets numbered_path, logs and leaves status unchanged', async () => {
    const { id, dir } = await project({ source: 'ok', segs: true });
    await enqueue('burn_in', id, {});
    await processOne();
    expect((await job(id)).status).toBe('done');
    const [p] = await query<any>('SELECT status, numbered_path FROM projects WHERE id=$1', [id]);
    expect(p.numbered_path).toBe(path.join(dir, 'numbered.mp4'));
    expect(p.status).toBe('ready_for_edit');
    expect(existsSync(p.numbered_path)).toBe(true);
    const logs = await query<any>("SELECT action FROM activity_logs WHERE action = 'project.burn_in'");
    expect(logs).toHaveLength(1);
    // re-render overwrites
    await enqueue('burn_in', id, {});
    await processOne();
    expect((await query<any>('SELECT status FROM jobs WHERE project_id=$1 ORDER BY id DESC', [id]))[0].status).toBe('done');
  });

  it('fails clearly without source or segments', async () => {
    const a = await project({ source: 'none', segs: true });
    await enqueue('burn_in', a.id, {});
    await processOne();
    expect(await job(a.id)).toMatchObject({ status: 'failed', error: expect.stringContaining('no source') });
    const b = await project({ source: 'ok', segs: false });
    await enqueue('burn_in', b.id, {});
    await processOne();
    expect(await job(b.id)).toMatchObject({ status: 'failed', error: expect.stringContaining('no segments') });
  });

  it('on ffmpeg failure leaves no temp output, no numbered_path, status unchanged', async () => {
    const { id, dir } = await project({ source: 'broken', segs: true });
    await enqueue('burn_in', id, {});
    await processOne();
    expect((await job(id)).status).toBe('failed');
    const [p] = await query<any>('SELECT status, numbered_path FROM projects WHERE id=$1', [id]);
    expect(p).toMatchObject({ status: 'ready_for_edit', numbered_path: null });
    expect(readdirSync(dir)).toEqual([]);
  });
});

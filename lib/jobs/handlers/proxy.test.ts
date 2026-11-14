import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { ffmpegBin } from '@/lib/ffmpeg/binaries';
import { clearHandlers, enqueue } from '@/lib/jobs/queue';
import { processOne } from '@/lib/jobs/worker';
import { createProxyHandler, proxyHandler } from './proxy';
import { registerHandler } from '@/lib/jobs/queue';

let dataDir: string;
beforeAll(async () => {
  await createTestDb();
  dataDir = mkdtempSync(path.join(tmpdir(), 'proxy-handler-'));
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
  registerHandler('proxy', proxyHandler);
  Object.assign(process.env, { MODE: 'test', DATABASE_URL: 'x', SESSION_SECRET: 's', KEY_ENCRYPTION_SECRET: 'k', DATA_DIR: dataDir });
});

async function project(withSource: boolean) {
  const [u] = await query<{ id: number }>("INSERT INTO users (email, name, role) VALUES ('a@x','A','user') RETURNING id");
  const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode, status) VALUES ($1,'t','raw','processing') RETURNING id", [u.id]);
  const id = Number(p.id);
  if (withSource) {
    mkdirSync(path.join(dataDir, String(id)), { recursive: true });
    const out = path.join(dataDir, String(id), 'source.mp4');
    spawnSync(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', 'color=c=blue:size=320x240:rate=10:duration=2', '-pix_fmt', 'yuv420p', out]);
  }
  return id;
}

describe('proxy job handler', () => {
  it('creates the proxy, records duration, sets ready_for_cuts and enqueues detect_cuts', async () => {
    const id = await project(true);
    await enqueue('proxy', id, {});
    await processOne();
    const [p] = await query<any>('SELECT status, proxy_path, duration_sec FROM projects WHERE id = $1', [id]);
    expect(p.status).toBe('ready_for_cuts');
    expect(p.proxy_path).toMatch(/proxy\.mp4$/);
    expect(Math.abs(Number(p.duration_sec) - 2)).toBeLessThan(0.5);
    const jobs = await query<any>('SELECT type, status FROM jobs WHERE project_id = $1 ORDER BY id', [id]);
    expect(jobs.map((j) => [j.type, j.status])).toEqual([['proxy', 'done'], ['detect_cuts', 'queued']]);
  });

  it('marks the project failed when ffmpeg fails', async () => {
    const id = await project(false);
    const jid = await enqueue('proxy', id, {});
    await processOne();
    const [p] = await query<any>('SELECT status FROM projects WHERE id = $1', [id]);
    expect(p.status).toBe('failed');
    expect((await query<any>('SELECT status FROM jobs WHERE id = $1', [jid]))[0].status).toBe('failed');
  });
});

describe('proxy job handler timeout', () => {
  it('a hung transcode fails the job with a clear timeout message and the project with failed', async () => {
    clearHandlers();
    registerHandler(
      'proxy',
      createProxyHandler({ makeProxy: async () => { throw new Error('ffmpeg proxy timed out after 3600000 ms'); } }),
    );
    const id = await project(true);
    const jid = await enqueue('proxy', id, {});
    await processOne();
    expect((await query<any>('SELECT status, error FROM jobs WHERE id = $1', [jid]))[0]).toEqual({ status: 'failed', error: 'ffmpeg proxy timed out after 3600000 ms' });
    expect((await query<any>('SELECT status FROM projects WHERE id = $1', [id]))[0].status).toBe('failed');
  });
});

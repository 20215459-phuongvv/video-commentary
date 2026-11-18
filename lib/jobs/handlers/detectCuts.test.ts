import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeDb, createTestDb, resetDb } from '@/db/testing';
import { query } from '@/db/client';
import { clearHandlers, enqueue, registerHandler } from '@/lib/jobs/queue';
import { processOne } from '@/lib/jobs/worker';
import { genThreeClips } from '@/lib/ffmpeg/testFixtures';
import { createDetectCutsHandler } from './detectCuts';
import { setSetting } from '@/lib/settings';

let dir: string;
let video: string;
beforeAll(async () => {
  await createTestDb();
  dir = mkdtempSync(path.join(tmpdir(), 'detect-handler-'));
  video = path.join(dir, 'three.mp4');
  genThreeClips(video);
});
afterAll(async () => {
  await closeDb();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetDb();
  clearHandlers();
  Object.assign(process.env, { MODE: 'test', DATABASE_URL: 'x', SESSION_SECRET: 's', KEY_ENCRYPTION_SECRET: 'k', DATA_DIR: path.join(dir, 'data') });
});

const hitsAt = (secs: number[], first = 1) => secs.map((sec, i) => ({ n: first + i, sec }));
async function setup(mode: 'raw' | 'numbered', extra: Partial<Parameters<typeof createDetectCutsHandler>[0]> = {}) {
  registerHandler('detect_cuts', createDetectCutsHandler(extra));
  const [u] = await query<{ id: number }>("INSERT INTO users (email, name, role) VALUES ('a@x','A','user') RETURNING id");
  const [p] = await query<{ id: number }>(
    "INSERT INTO projects (owner_id, title, mode, status, proxy_path, duration_sec) VALUES ($1,'t',$2,'ready_for_cuts',$3,6) RETURNING id",
    [u.id, mode, video],
  );
  return { uid: Number(u.id), id: Number(p.id) };
}
const segs = (id: number) => query<any>('SELECT idx, start_sec, end_sec, description, stale, label, excluded FROM segments WHERE project_id=$1 ORDER BY idx', [id]);
const job = async (id: number) => (await query<any>('SELECT status, error, progress FROM jobs WHERE project_id=$1', [id]))[0];

describe('detect_cuts handler', () => {
  it('an out-of-range stored sceneThreshold falls back to the default instead of failing the job', async () => {
    await setSetting('sceneThreshold', 7);
    const { id } = await setup('raw');
    await enqueue('detect_cuts', id, {});
    await processOne();
    expect((await job(id)).status).toBe('done');
    expect((await segs(id)).length).toBeGreaterThan(1);
  });
  it('raw mode: writes segments from scene cuts, sets ready_for_edit, logs', async () => {
    const { id } = await setup('raw');
    await enqueue('detect_cuts', id, {});
    await processOne();
    expect((await job(id)).status).toBe('done');
    const s = await segs(id);
    expect(s).toHaveLength(3);
    expect(Math.abs(Number(s[1].start_sec) - 2)).toBeLessThan(0.3);
    expect(Number(s[2].end_sec)).toBe(6);
    expect(s.every((r: any) => r.stale === false && (r.description ?? '') === '')).toBe(true);
    const [p] = await query<any>('SELECT status FROM projects WHERE id=$1', [id]);
    expect(p.status).toBe('ready_for_edit');
    const logs = await query<any>("SELECT action FROM activity_logs WHERE action LIKE 'project.detect_cuts%'");
    expect(logs.map((l) => l.action)).toEqual(['project.detect_cuts']);
  });

  it('numbered mode: snaps detected numbers to cuts, labels segments, reads the project proxy', async () => {
    let seen = '';
    const { id } = await setup('numbered', { readNumbers: async (file) => ((seen = file), hitsAt([0, 2.4, 4.3])) });
    await enqueue('detect_cuts', id, {});
    await processOne();
    expect((await job(id)).status).toBe('done');
    const s = await segs(id);
    expect(s).toHaveLength(3);
    expect(Math.abs(Number(s[1].start_sec) - 2)).toBeLessThan(0.3);
    expect(Math.abs(Number(s[2].start_sec) - 4)).toBeLessThan(0.3);
    expect(s.map((r: any) => [r.label, r.excluded])).toEqual([[1, false], [2, false], [3, false]]);
    expect(seen).toBe(video);
  });

  it('numbered mode: video before the first number becomes an excluded intro segment without a label', async () => {
    const { id } = await setup('numbered', { readNumbers: async () => hitsAt([2.4, 4.3]) });
    await enqueue('detect_cuts', id, {});
    await processOne();
    const s = await segs(id);
    expect(s.map((r: any) => [r.idx, r.label, r.excluded])).toEqual([[1, null, true], [2, 1, false], [3, 2, false]]);
    expect(Number(s[0].start_sec)).toBe(0);
    expect(Math.abs(Number(s[0].end_sec) - 2)).toBeLessThan(0.3);
  });

  it('numbered mode: a number that never appears has no segment; the previous one runs until the next detected number', async () => {
    const { id } = await setup('numbered', { readNumbers: async () => [{ n: 1, sec: 0 }, { n: 3, sec: 4.3 }] });
    await enqueue('detect_cuts', id, {});
    await processOne();
    const s = await segs(id);
    expect(s.map((r: any) => [r.idx, r.label])).toEqual([[1, 1], [2, 3]]);
    expect(Math.abs(Number(s[0].end_sec) - 4)).toBeLessThan(0.3);
    expect(Number(s[1].end_sec)).toBe(6);
  });

  it('numbered mode falls back to scene cuts when reading the numbers throws, and logs the fallback', async () => {
    const { id } = await setup('numbered', { readNumbers: async () => { throw new Error('ocr boom'); } });
    await enqueue('detect_cuts', id, {});
    await processOne();
    expect((await job(id)).status).toBe('done');
    const s = await segs(id);
    expect(s).toHaveLength(3);
    expect(s.every((r: any) => r.label === null && r.excluded === false)).toBe(true);
    const [l] = await query<any>("SELECT detail FROM activity_logs WHERE action='project.detect_cuts_fallback'");
    expect(l.detail).toEqual({ error: 'ocr boom' });
    const [d] = await query<any>("SELECT detail FROM activity_logs WHERE action='project.detect_cuts'");
    expect(d.detail.fallback).toBe(true);
  });

  it('numbered mode falls back to scene cuts when no number is found', async () => {
    const { id } = await setup('numbered', { readNumbers: async () => [] });
    await enqueue('detect_cuts', id, {});
    await processOne();
    expect(await segs(id)).toHaveLength(3);
    const [l] = await query<any>("SELECT detail FROM activity_logs WHERE action='project.detect_cuts_fallback'");
    expect(l.detail).toEqual({ reason: 'no_numbers', hitCount: 0 });
  });

  it('refuses to overwrite segments that have descriptions', async () => {
    const { id } = await setup('raw');
    await query("INSERT INTO segments (project_id, idx, start_sec, end_sec, description) VALUES ($1,1,0,6,'hello')", [id]);
    await enqueue('detect_cuts', id, {});
    await processOne();
    const j = await job(id);
    expect(j.status).toBe('failed');
    expect(j.error).toBe('segments already exist');
    expect((await segs(id))[0].description).toBe('hello');
  });

  it('replaces existing segments that have no descriptions', async () => {
    const { id } = await setup('raw');
    await query("INSERT INTO segments (project_id, idx, start_sec, end_sec) VALUES ($1,1,0,6)", [id]);
    await enqueue('detect_cuts', id, {});
    await processOne();
    expect(await segs(id)).toHaveLength(3);
  });

  it('zero scene cuts yields a single whole-video segment', async () => {
    const { id } = await setup('raw', { detectScenes: async () => [] });
    await enqueue('detect_cuts', id, {});
    await processOne();
    const s = await segs(id);
    expect(s).toHaveLength(1);
    expect([Number(s[0].start_sec), Number(s[0].end_sec)]).toEqual([0, 6]);
  });

  it('numbered happy path: segment count equals N, idx k is number k, detail has counts', async () => {
    const { id } = await setup('numbered', { readNumbers: async () => hitsAt([0, 2.4, 4.3]) });
    await enqueue('detect_cuts', id, {});
    await processOne();
    const s = await segs(id);
    expect(s.map((r: any) => r.idx)).toEqual([1, 2, 3]);
    const [d] = await query<any>("SELECT detail FROM activity_logs WHERE action='project.detect_cuts'");
    expect(d.detail).toMatchObject({ numberCount: 3, segmentCount: 3, fallback: false });
  });

  it('numbered mode keeps N segments when two numbers would snap to the same cut', async () => {
    const { id } = await setup('numbered', { readNumbers: async () => hitsAt([0, 1.6, 2.3, 5]) }); // 1.6 and 2.3 both near the cut at 2
    await enqueue('detect_cuts', id, {});
    await processOne();
    expect(await segs(id)).toHaveLength(4);
  });

  it.each([
    ['ffmpeg failure', { detectScenes: async (): Promise<number[]> => { throw new Error('ffmpeg exited with code 1'); } }],
    ['ffmpeg timeout', { detectScenes: async (): Promise<number[]> => { throw new Error('scene detection timed out after 600000 ms'); } }],
  ])('on %s the job fails and the project leaves ready_for_cuts for failed', async (_n, deps) => {
    const { id } = await setup('raw', deps);
    await enqueue('detect_cuts', id, {});
    await processOne();
    expect((await job(id)).status).toBe('failed');
    const [p] = await query<any>('SELECT status FROM projects WHERE id=$1', [id]);
    expect(p.status).toBe('failed');
  });
  it('a missing proxy fails the job and the project', async () => {
    const { id } = await setup('raw');
    await query('UPDATE projects SET proxy_path = NULL WHERE id=$1', [id]);
    await enqueue('detect_cuts', id, {});
    await processOne();
    expect(await job(id)).toMatchObject({ status: 'failed', error: 'project has no proxy video yet' });
    expect((await query<any>('SELECT status FROM projects WHERE id=$1', [id]))[0].status).toBe('failed');
  });
  it('the failure reset is guarded: a project no longer in ready_for_cuts keeps its status', async () => {
    const { id } = await setup('raw', {
      detectScenes: async () => {
        await query("UPDATE projects SET status='ready_for_edit' WHERE id=$1", [id]);
        throw new Error('boom');
      },
    });
    await enqueue('detect_cuts', id, {});
    await processOne();
    expect((await job(id)).status).toBe('failed');
    expect((await query<any>('SELECT status FROM projects WHERE id=$1', [id]))[0].status).toBe('ready_for_edit');
  });
  it('rewriting segments deletes a stale numbered render and nulls numbered_path', async () => {
    const dataDir = path.join(dir, 'data');
    {
      const { id } = await setup('raw');
      const file = path.join(dataDir, String(id), 'numbered.mp4');
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, 'old');
      await query('UPDATE projects SET numbered_path = $2 WHERE id = $1', [id, file]);
      await enqueue('detect_cuts', id, {});
      await processOne();
      expect((await job(id)).status).toBe('done');
      expect(existsSync(file)).toBe(false);
      expect((await query<any>('SELECT numbered_path FROM projects WHERE id=$1', [id]))[0].numbered_path).toBeNull();
    }
  });
  it('count mismatch fallback is no longer triggered — buildNumberedSegments always succeeds when hits are non-empty', async () => {
    // Previously, hits too close together caused fromBoundaries to drop a start → null → fallback.
    // Now buildNumberedSegments always produces segments directly from hit timestamps.
    const { id } = await setup('numbered', { detectScenes: async () => [], readNumbers: async () => hitsAt([0, 0.02, 3]) });
    await enqueue('detect_cuts', id, {});
    await processOne();
    expect((await job(id)).status).toBe('done');
    // 3 hits starting at 0 → no intro → 3 segments
    expect(await segs(id)).toHaveLength(3);
    const logs = await query<any>("SELECT action FROM activity_logs WHERE action LIKE 'project.detect_cuts%'");
    expect(logs.map((l: any) => l.action)).toEqual(['project.detect_cuts']);
  });
});

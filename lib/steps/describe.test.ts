import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { closeDb, createTestDb, resetDb } from '@/db/testing';
import { query } from '@/db/client';
import type { GeminiPool } from '@/lib/gemini/pool';
import { formatRange, formatTime } from '@/lib/format/time';
import { getPrompt } from '@/lib/prompts/templates';
import { clearHandlers, enqueue, registerHandler } from '@/lib/jobs/queue';
import { processOne } from '@/lib/jobs/worker';
import { applySegmentOp } from '@/lib/segments/apply';
import { createDescribeHandler } from '@/lib/jobs/handlers/describe';
import { DescribeParseError, parseDescriptions, renderDescribePrompt, runDescribe } from './describe';

beforeAll(async () => {
  await createTestDb();
});
afterAll(async () => {
  await closeDb();
});
beforeEach(async () => {
  await resetDb();
  clearHandlers();
  delete process.env.PROMPTS_DIR;
});

const promptFile = readFileSync(path.join(process.cwd(), 'docs/prompts/prompt-1-describe.md'), 'utf8');
const json = (...t: string[]) => JSON.stringify({ descriptions: t.map((text, i) => ({ idx: i + 1, text })) });

async function setup(opts: { edited?: number[] } = {}) {
  const [u] = await query<{ id: number }>("INSERT INTO users (email, name, role) VALUES ('a@x','A','user') RETURNING id");
  const [p] = await query<{ id: number }>(
    "INSERT INTO projects (owner_id, title, mode, status, proxy_path, duration_sec) VALUES ($1,'t','raw','ready_for_edit','/tmp/proxy.mp4',130) RETURNING id",
    [u.id],
  );
  const id = Number(p.id);
  const bounds = [0, 5, 65.9, 130];
  for (let i = 0; i < 3; i++) {
    await query('INSERT INTO segments (project_id, idx, start_sec, end_sec, description, description_edited, stale) VALUES ($1,$2,$3,$4,$5,$6,true)', [
      id, i + 1, bounds[i], bounds[i + 1], opts.edited?.includes(i + 1) ? `mine ${i + 1}` : '', !!opts.edited?.includes(i + 1),
    ]);
  }
  return { id, uid: Number(u.id) };
}
const fakePool = (text: string, during?: () => Promise<void>) => {
  const generate = vi.fn(async () => {
    await during?.();
    return { text, inputTokens: 1, outputTokens: 1, apiKeyId: 1 };
  });
  return { pool: { generate } as unknown as GeminiPool, generate };
};
const rows = (id: number) => query<any>('SELECT idx, description, description_edited, stale FROM segments WHERE project_id=$1 ORDER BY idx', [id]);
const status = async (id: number) => (await query<any>('SELECT status FROM projects WHERE id=$1', [id]))[0].status;

describe('prompt rendering', () => {
  it('renders {N} with the segment count and keeps the rest of the prompt text byte-identical', () => {
    expect(promptFile).toContain('{N}');
    const out = renderDescribePrompt(7);
    expect(out).toBe(promptFile.split('{N}').join('7'));
    expect(out).not.toContain('{N}');
    expect(out.endsWith('\n')).toBe(promptFile.endsWith('\n'));
  });
  it('getPrompt prefers the highest active DB version over the file, and errors clearly when the file is missing', async () => {
    expect(await getPrompt('describe')).toBe(promptFile);
    await query("INSERT INTO prompt_templates (name, version, body, active) VALUES ('describe',1,'v1',true),('describe',2,'v2',true),('describe',3,'v3',false)");
    expect(await getPrompt('describe')).toBe('v2');
    await query("DELETE FROM prompt_templates");
    process.env.PROMPTS_DIR = '/nonexistent-dir';
    await expect(getPrompt('comment')).rejects.toThrow(/prompt file not found/);
  });
});

describe('time format', () => {
  it('formats mm:ss rounded down, folding hours, and ranges with an en dash', () => {
    expect(formatTime(0)).toBe('00:00');
    expect(formatTime(59.9)).toBe('00:59');
    expect(formatTime(3665)).toBe('61:05');
    expect(formatRange(5, 65.9)).toBe('00:05–01:05');
  });
});

describe('parseDescriptions', () => {
  it('parse accepts exactly n items (any order, echoed numbering stripped)', () => {
    const t = JSON.stringify({ descriptions: [{ idx: 2, text: ' 2. Hai ' }, { idx: 1, text: '1: Một' }, { idx: 3, text: 'Ba' }] });
    expect(parseDescriptions(t, 3)).toEqual(['Một', 'Hai', 'Ba']);
  });
  it('parse throws on missing item 3', () => {
    const t = json('a', 'b');
    expect(() => parseDescriptions(t, 3)).toThrow(DescribeParseError);
    const gap = JSON.stringify({ descriptions: [{ idx: 1, text: 'a' }, { idx: 2, text: 'b' }, { idx: 4, text: 'c' }] });
    expect(() => parseDescriptions(gap, 3)).toThrow(DescribeParseError);
    expect(() => parseDescriptions(json('a', 'a', ' '), 3)).toThrow(DescribeParseError);
    const dup = JSON.stringify({ descriptions: [{ idx: 1, text: 'a' }, { idx: 1, text: 'b' }, { idx: 3, text: 'c' }] });
    expect(() => parseDescriptions(dup, 3)).toThrow(/idx/);
  });
  it('error message includes the first 300 characters of the response', () => {
    const raw = 'x'.repeat(500);
    try {
      parseDescriptions(raw, 2);
      throw new Error('no throw');
    } catch (e: any) {
      expect(e).toBeInstanceOf(DescribeParseError);
      expect(e.message).toContain('x'.repeat(300));
      expect(e.message).not.toContain('x'.repeat(301));
    }
  });
  it('falls back to numbered plain-text lines only when they yield exactly n items', () => {
    expect(parseDescriptions('1. Một\n2. Hai\n', 2)).toEqual(['Một', 'Hai']);
    expect(() => parseDescriptions('1. Một\n2. Hai', 3)).toThrow(DescribeParseError);
    expect(() => parseDescriptions('1. Một\nlời bình\n2. Hai', 2)).toThrow(DescribeParseError);
  });
});

describe('runDescribe', () => {
  it('sends video, rendered prompt and timing table; saves all in one go and clears stale', async () => {
    const { id, uid } = await setup();
    const { pool, generate } = fakePool(json('Một.', 'Hai.', 'Ba.'));
    const r = await runDescribe(id, {}, { getPool: () => pool });
    expect(r).toEqual({ saved: 3, skipped: 0, flagged: [] });
    expect((await rows(id)).map((x: any) => [x.description, x.stale, x.description_edited])).toEqual([
      ['Một.', false, false], ['Hai.', false, false], ['Ba.', false, false],
    ]);
    expect(await status(id)).toBe('described');
    const [req, ctx] = generate.mock.calls[0] as unknown as [any, any];
    expect(req.parts[0]).toEqual({ localPath: '/tmp/proxy.mp4' });
    expect(req.parts[1].text).toBe(renderDescribePrompt(3));
    expect(req.parts[2].text).toBe('Thời gian các đoạn (mm:ss–mm:ss):\nĐoạn 1: 00:00–00:05\nĐoạn 2: 00:05–01:05\nĐoạn 3: 01:05–02:10');
    expect(req.responseSchema).toBeTruthy();
    expect(ctx).toEqual({ userId: uid, projectId: id });
  });

  it('flags comments_stale only for segments whose description text changed', async () => {
    const { id } = await setup();
    await runDescribe(id, {}, { getPool: () => fakePool(json('A', 'B', 'C')).pool });
    await query('UPDATE segments SET comments_stale = false WHERE project_id=$1', [id]);
    await runDescribe(id, {}, { getPool: () => fakePool(json('A', 'B2', 'C')).pool });
    const cs = await query<any>('SELECT comments_stale FROM segments WHERE project_id=$1 ORDER BY idx', [id]);
    expect(cs.map((r: any) => r.comments_stale)).toEqual([false, true, false]);
  });

  it('edited descriptions are not overwritten on re-run', async () => {
    const { id } = await setup({ edited: [2] });
    const { pool } = fakePool(json('A', 'B', 'C'));
    const r = await runDescribe(id, {}, { getPool: () => pool });
    expect(r).toMatchObject({ saved: 2, skipped: 1 });
    expect((await rows(id)).map((x: any) => x.description)).toEqual(['A', 'mine 2', 'C']);
  });

  it('overwriteEdited replaces them', async () => {
    const { id } = await setup({ edited: [2] });
    const { pool } = fakePool(json('A', 'B', 'C'));
    const r = await runDescribe(id, { overwriteEdited: true }, { getPool: () => pool });
    expect(r).toMatchObject({ saved: 3, skipped: 0 });
    const s = await rows(id);
    expect(s[1]).toMatchObject({ description: 'B', description_edited: false, stale: false });
  });

  it('onlySegmentIdx saves only the target but still sends everything; edited target is skipped without overwrite', async () => {
    const { id } = await setup({ edited: [3] });
    const { pool, generate } = fakePool(json('A', 'B', 'C'));
    const r = await runDescribe(id, { onlySegmentIdx: 2 }, { getPool: () => pool });
    expect(r).toMatchObject({ saved: 1, skipped: 0 });
    expect((await rows(id)).map((x: any) => x.description)).toEqual(['', 'B', 'mine 3']);
    expect((generate.mock.calls[0] as any)[0].parts[2].text).toContain('Đoạn 3');
    const r2 = await runDescribe(id, { onlySegmentIdx: 3 }, { getPool: () => pool });
    expect(r2).toMatchObject({ saved: 0, skipped: 1 });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('failed parse stores nothing and keeps the previous status', async () => {
    const { id } = await setup();
    const { pool } = fakePool(json('A', 'B'));
    await expect(runDescribe(id, {}, { getPool: () => pool })).rejects.toThrow(DescribeParseError);
    expect((await rows(id)).map((x: any) => [x.description, x.stale])).toEqual([['', true], ['', true], ['', true]]);
    expect(await status(id)).toBe('ready_for_edit');
  });

  it('description over 2 sentences is flagged (warning only)', async () => {
    const { id } = await setup();
    const { pool } = fakePool(json('Một. Hai.', 'Một. Hai! Ba? Bốn…', 'Chỉ một câu...'));
    const r = await runDescribe(id, {}, { getPool: () => pool });
    expect(r.flagged).toEqual([2]);
    expect(r.saved).toBe(3);
  });

  it('uses the DB prompt when active', async () => {
    const { id } = await setup();
    await query("INSERT INTO prompt_templates (name, version, body, active) VALUES ('describe',1,'Mô tả {N} đoạn, {N}.',true)");
    const { pool, generate } = fakePool(json('A', 'B', 'C'));
    await runDescribe(id, {}, { getPool: () => pool });
    expect((generate.mock.calls[0] as any)[0].parts[1].text).toBe('Mô tả 3 đoạn, 3.');
  });
});

describe('runDescribe concurrency and status', () => {
  it('a description edited mid-run is not overwritten and counts as skipped', async () => {
    const { id } = await setup();
    const { pool } = fakePool(json('A', 'B', 'C'), async () => {
      await query("UPDATE segments SET description='mine', description_edited=true WHERE project_id=$1 AND idx=2", [id]);
    });
    const r = await runDescribe(id, {}, { getPool: () => pool });
    expect(r).toMatchObject({ saved: 2, skipped: 1 });
    expect((await rows(id)).map((x: any) => [x.description, x.description_edited])).toEqual([['A', false], ['mine', true], ['C', false]]);
  });
  it.each([
    ['merge', (id: number) => applySegmentOp(id, { op: 'merge', idx: 1, expect: { startSec: 0, endSec: 5 } })],
    ['split', (id: number) => applySegmentOp(id, { op: 'split', idx: 1, atSec: 2, expect: { startSec: 0, endSec: 5 } })],
    ['setStart', (id: number) => applySegmentOp(id, { op: 'setStart', idx: 2, startSec: 6, expect: { startSec: 5, endSec: 65.9 } })],
  ])('a %s mid-run fails the job and saves nothing', async (_n, op) => {
    const { id } = await setup();
    const { pool } = fakePool(json('A', 'B', 'C'), async () => {
      await op(id);
    });
    await expect(runDescribe(id, {}, { getPool: () => pool })).rejects.toThrow('segments changed during describe');
    expect((await rows(id)).every((x: any) => x.description === '' || x.description === undefined)).toBe(true);
    expect(await status(id)).toBe('ready_for_edit');
  });
  it('failure restores status only if it is still describing', async () => {
    const { id } = await setup();
    const { pool } = fakePool('garbage', async () => {
      await query("UPDATE projects SET status='commenting' WHERE id=$1", [id]);
    });
    await expect(runDescribe(id, {}, { getPool: () => pool })).rejects.toThrow();
    expect(await status(id)).toBe('commenting');
  });
  it.each(['commenting', 'commented', 'exported'])('success keeps a later status (%s)', async (st) => {
    const { id } = await setup();
    await query('UPDATE projects SET status=$2 WHERE id=$1', [id, st]);
    const { pool } = fakePool(json('A', 'B', 'C'));
    await runDescribe(id, { onlySegmentIdx: 1 }, { getPool: () => pool });
    expect(await status(id)).toBe(st);
  });
  it('a stale describing project ends as described on success and ready_for_edit on failure', async () => {
    const { id } = await setup();
    await query("UPDATE projects SET status='describing' WHERE id=$1", [id]);
    await expect(runDescribe(id, {}, { getPool: () => fakePool('garbage').pool })).rejects.toThrow();
    expect(await status(id)).toBe('ready_for_edit');
    await query("UPDATE projects SET status='describing' WHERE id=$1", [id]);
    await runDescribe(id, {}, { getPool: () => fakePool(json('A', 'B', 'C')).pool });
    expect(await status(id)).toBe('described');
  });
  it('success from ready_for_edit or described gives described', async () => {
    const { id } = await setup();
    const { pool } = fakePool(json('A', 'B', 'C'));
    await runDescribe(id, {}, { getPool: () => pool });
    expect(await status(id)).toBe('described');
    await runDescribe(id, { overwriteEdited: true }, { getPool: () => pool });
    expect(await status(id)).toBe('described');
  });
});

describe('describe handler', () => {
  it('runs via the queue, logs saved/skipped/flagged', async () => {
    const { id } = await setup({ edited: [1] });
    const { pool } = fakePool(json('A', 'B. C. D.', 'C'));
    registerHandler('describe', createDescribeHandler({ getPool: () => pool }));
    await enqueue('describe', id, {});
    await processOne();
    const [j] = await query<any>('SELECT status, progress FROM jobs WHERE project_id=$1', [id]);
    expect(j.status).toBe('done');
    const [l] = await query<any>("SELECT detail FROM activity_logs WHERE action='project.describe'");
    expect(l.detail).toMatchObject({ saved: 2, skipped: 1, flagged: [2], warnings: [2] });
  });
  it('fails the job with the response excerpt on parse failure', async () => {
    const { id } = await setup();
    const { pool } = fakePool('garbage output');
    registerHandler('describe', createDescribeHandler({ getPool: () => pool }));
    await enqueue('describe', id, {});
    await processOne();
    const [j] = await query<any>('SELECT status, error FROM jobs WHERE project_id=$1', [id]);
    expect(j.status).toBe('failed');
    expect(j.error).toContain('garbage output');
  });
});

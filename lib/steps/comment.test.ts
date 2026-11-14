import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { closeDb, createTestDb, resetDb } from '@/db/testing';
import { query } from '@/db/client';
import type { GeminiPool, GenerateRequest } from '@/lib/gemini/pool';
import { setSetting } from '@/lib/settings';
import { applySegmentOp } from '@/lib/segments/apply';
import { clearHandlers, enqueue, registerHandler } from '@/lib/jobs/queue';
import { processOne } from '@/lib/jobs/worker';
import { createCommentHandler } from '@/lib/jobs/handlers/comment';
import { runDescribe } from './describe';
import { commentResponseSchema } from './commentSchema';
import { CommentParseError, CONTEXT_HEADER, runComment, SITUATIONS_HEADER } from './comment';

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

const promptFile = readFileSync(path.join(process.cwd(), 'docs/prompts/prompt-2-comment.md'), 'utf8');

type Opt = { reasoning: string; anchors: { vi: string; es: string; pt: string }; text: { vi: string; es: string; pt: string } };
const good = (i: number, j: number, tag = ''): Opt => ({
  reasoning: `tư duy ${i}.${j}${tag}`,
  anchors: { vi: `con mèo ${i}x${j}${tag}`, es: `el gato ${i}x${j}${tag}`, pt: `o gato ${i}x${j}${tag}` },
  text: { vi: `Con mèo ${i}x${j}${tag} nhìn camera.`, es: `El gato ${i}x${j}${tag} mira la cámara.`, pt: `O gato ${i}x${j}${tag} olha a câmera.` },
});
const tooLong = (i: number, j: number): Opt => ({ ...good(i, j), text: { ...good(i, j).text, es: `El gato ${i}x${j} ${'muy '.repeat(20)}` } });

/** Situation numbers in a request (the part after the prompt). */
const asked = (req: GenerateRequest) => {
  const p = req.parts[2] as { text: string };
  expect(p.text.startsWith(SITUATIONS_HEADER)).toBe(true);
  return [...p.text.matchAll(/^(\d+): /gm)].map((m) => Number(m[1]));
};
const items = (idxs: number[], k = 3, mk: (i: number, j: number) => Opt = good) => JSON.stringify({ items: idxs.map((i) => ({ idx: i, options: Array.from({ length: k }, (_, j) => mk(i, j + 1)) })) });

type Responder = (req: GenerateRequest, call: number) => string | Promise<string>;
const fakePool = (respond: Responder = (r) => items(asked(r))) => {
  let n = 0;
  const generate = vi.fn(async (req: GenerateRequest, _ctx?: unknown) => ({ text: await respond(req, ++n), inputTokens: 1, outputTokens: 1, apiKeyId: 1 }));
  return { pool: { generate } as unknown as GeminiPool, generate };
};
const reqOf = (g: ReturnType<typeof fakePool>['generate'], call: number) => g.mock.calls[call][0] as GenerateRequest;
const textParts = (r: GenerateRequest) => r.parts.map((p) => ('text' in p ? p.text : null));

async function setup(n: number, o: { status?: string; empty?: number[] } = {}) {
  const [u] = await query<{ id: number }>("INSERT INTO users (email, name, role) VALUES ('a@x','A','user') RETURNING id");
  const [p] = await query<{ id: number }>(
    "INSERT INTO projects (owner_id, title, mode, status, proxy_path, duration_sec) VALUES ($1,'t','raw',$2,'/tmp/proxy.mp4',$3) RETURNING id",
    [u.id, o.status ?? 'described', n * 10],
  );
  const id = Number(p.id);
  for (let i = 1; i <= n; i++) {
    await query('INSERT INTO segments (project_id, idx, start_sec, end_sec, description) VALUES ($1,$2,$3,$4,$5)', [
      id, i, (i - 1) * 10, i * 10, o.empty?.includes(i) ? '  ' : `mô tả ${i}`,
    ]);
  }
  return { id, uid: Number(u.id) };
}
const segId = async (id: number, idx: number) => Number((await query<{ id: number }>('SELECT id FROM segments WHERE project_id=$1 AND idx=$2', [id, idx]))[0].id);
const opts = (id: number) =>
  query<any>(
    `SELECT s.idx, o.option_no, o.selected, o.edited, o.anchor_vi, o.reasoning, o.text_es, o.problems FROM comment_options o JOIN segments s ON s.id = o.segment_id
     WHERE s.project_id = $1 ORDER BY s.idx, o.option_no`,
    [id],
  );
const countBySeg = async (id: number) => {
  const m: Record<number, number> = {};
  for (const r of await opts(id)) m[r.idx] = (m[r.idx] ?? 0) + 1;
  return m;
};
const flags = async (id: number) =>
  (await query<any>('SELECT idx, stale, comments_stale FROM segments WHERE project_id=$1 ORDER BY idx', [id])).map((r) => [r.idx, r.stale, r.comments_stale]);
const status = async (id: number) => (await query<any>('SELECT status FROM projects WHERE id=$1', [id]))[0].status;
async function addOption(id: number, idx: number, no: number, o: { edited?: boolean; selected?: boolean; tag?: string } = {}) {
  const g = good(idx, no, o.tag ?? '');
  await query(
    `INSERT INTO comment_options (segment_id, option_no, reasoning, selected, anchor_vi, anchor_es, anchor_pt, text_vi, text_es, text_pt, edited)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [await segId(id, idx), no, g.reasoning, !!o.selected, g.anchors.vi, g.anchors.es, g.anchors.pt, g.text.vi, g.text.es, g.text.pt, !!o.edited],
  );
}

describe('commentResponseSchema', () => {
  it('accepts the structured shape and rejects missing language fields', () => {
    expect(commentResponseSchema.safeParse(JSON.parse(items([1]))).success).toBe(true);
    const bad = { items: [{ idx: 1, options: [{ reasoning: 'r', anchors: { vi: 'a', es: 'b' }, text: { vi: 'a', es: 'b', pt: 'c' } }] }] };
    expect(commentResponseSchema.safeParse(bad).success).toBe(false);
  });
});

describe('runComment batching and prompt', () => {
  it('12 segments are sent in 3 batches of 5, 5, 2 with video, prompt, situations and instruction', async () => {
    const { id, uid } = await setup(12);
    const { pool, generate } = fakePool();
    const r = await runComment(id, {}, { getPool: () => pool });
    expect(generate).toHaveBeenCalledTimes(3);
    expect([0, 1, 2].map((c) => asked(reqOf(generate, c)))).toEqual([[1, 2, 3, 4, 5], [6, 7, 8, 9, 10], [11, 12]]);
    const first = reqOf(generate, 0);
    expect(first.parts[0]).toEqual({ localPath: '/tmp/proxy.mp4' });
    expect(textParts(first)[1]).toBe(promptFile);
    expect(textParts(first)[2]).toContain('2: mô tả 2 (00:10–00:20)');
    expect(first.parts).toHaveLength(4); // no context for the first batch
    expect(textParts(first)[3]).toMatch(/exactly 3 options/);
    expect(textParts(first)[3]).toMatch(/17 words/);
    expect(first.responseSchema).toBeTruthy();
    expect(generate.mock.calls[0][1]).toEqual({ userId: uid, projectId: id });
    expect(r).toMatchObject({ generated: 12, skippedEmpty: 0, retried: 0, problems: 0, failedSegments: 0 });
    const rows = await opts(id);
    expect(rows).toHaveLength(36);
    expect(rows.filter((x) => x.idx === 7).map((x) => [x.option_no, x.selected, x.edited, x.problems])).toEqual([
      [1, false, false, []], [2, false, false, []], [3, false, false, []],
    ]);
    expect(await status(id)).toBe('commented');
  });

  it('batch 2 prompt contains anchors and reasoning from the last 5 segments of batch 1', async () => {
    const { id } = await setup(12);
    const { pool, generate } = fakePool();
    await runComment(id, {}, { getPool: () => pool });
    const ctx2 = textParts(reqOf(generate, 1))[3]!;
    expect(ctx2.startsWith(CONTEXT_HEADER)).toBe(true);
    expect(reqOf(generate, 1).parts).toHaveLength(5);
    for (let i = 1; i <= 5; i++) {
      const g = good(i, 1);
      for (const s of [g.anchors.vi, g.reasoning, g.text.vi, g.text.es, g.text.pt]) expect(ctx2).toContain(s);
      expect(ctx2).not.toContain(good(i, 2).anchors.vi); // first option only, nothing selected
    }
    const ctx3 = textParts(reqOf(generate, 2))[3]!;
    expect(ctx3).toContain(good(10, 1).anchors.vi);
    expect(ctx3).toContain(good(6, 1).anchors.vi);
    expect(ctx3).not.toContain(good(5, 1).anchors.vi);
  });

  it('the context uses the selected option when there is one', async () => {
    const { id } = await setup(6);
    for (let i = 1; i <= 5; i++) for (let j = 1; j <= 3; j++) await addOption(id, i, j, { selected: i === 3 && j === 2 });
    const { pool, generate } = fakePool();
    await runComment(id, {}, { getPool: () => pool });
    expect(asked(reqOf(generate, 0))).toEqual([6]);
    const ctx = textParts(reqOf(generate, 0))[3]!;
    expect(ctx).toContain(good(3, 2).anchors.vi);
    expect(ctx).not.toContain(good(3, 1).anchors.vi);
    expect(ctx).toContain(good(4, 1).anchors.vi);
  });

  it('regenerating a middle segment sends only it, with 2 neighbours on each side as context', async () => {
    const { id } = await setup(7);
    const { pool, generate } = fakePool();
    await runComment(id, {}, { getPool: () => pool });
    await runComment(id, { onlySegmentIdx: 4 }, { getPool: () => pool });
    const req = reqOf(generate, 2);
    expect(asked(req)).toEqual([4]);
    const ctx = textParts(req)[3]!;
    expect(ctx.startsWith(CONTEXT_HEADER)).toBe(true);
    for (const i of [2, 3, 5, 6]) expect(ctx).toContain(good(i, 1).anchors.vi);
    for (const i of [1, 4, 7]) expect(ctx).not.toContain(good(i, 1).anchors.vi);
    expect(await countBySeg(id)).toEqual({ 1: 3, 2: 3, 3: 3, 4: 3, 5: 3, 6: 3, 7: 3 });
  });

  it('option count 5 produces 5 options per segment', async () => {
    const { id } = await setup(3);
    await setSetting('optionCount', 5);
    const { pool, generate } = fakePool((r) => items(asked(r), 5));
    await runComment(id, {}, { getPool: () => pool });
    expect(textParts(reqOf(generate, 0)).at(-1)).toMatch(/exactly 5 options/);
    expect(await countBySeg(id)).toEqual({ 1: 5, 2: 5, 3: 5 });
  });

  it.each([2, 6, 3.5, 'x'])('option count %s in settings falls back to 3 instead of failing', async (k) => {
    const { id } = await setup(3);
    await setSetting('optionCount', k);
    const { pool, generate } = fakePool((r) => items(asked(r), 3));
    await runComment(id, {}, { getPool: () => pool });
    expect(generate).toHaveBeenCalled();
    expect(await countBySeg(id)).toEqual({ 1: 3, 2: 3, 3: 3 });
  });
});

describe('runComment validation and retry', () => {
  it('a validation failure triggers exactly one retry', async () => {
    const { id } = await setup(3);
    const { pool, generate } = fakePool((r, n) => (n === 1 ? items(asked(r), 3, (i, j) => (i === 2 && j === 2 ? tooLong(i, j) : good(i, j))) : items(asked(r), 3, (i, j) => good(i, j, 'r'))));
    const r = await runComment(id, {}, { getPool: () => pool });
    expect(generate).toHaveBeenCalledTimes(2);
    const retry = reqOf(generate, 1);
    expect(asked(retry)).toEqual([2]);
    expect(textParts(retry).at(-1)).toMatch(/too_long_es/);
    expect(r).toMatchObject({ generated: 3, retried: 1, problems: 0 });
    const rows = await opts(id);
    expect(rows.filter((x) => x.idx === 2).map((x) => x.anchor_vi)).toEqual(['con mèo 2x1r', 'con mèo 2x2r', 'con mèo 2x3r']);
    expect(rows.filter((x) => x.idx === 1).map((x) => x.anchor_vi)).toEqual(['con mèo 1x1', 'con mèo 1x2', 'con mèo 1x3']);
    expect(rows.every((x) => x.problems.length === 0)).toBe(true);
  });

  it('a wrong number of options also triggers the retry', async () => {
    const { id } = await setup(2);
    const { pool, generate } = fakePool((r, n) => (n === 1 ? JSON.stringify({ items: [{ idx: 1, options: [good(1, 1), good(1, 2)] }, { idx: 2, options: [1, 2, 3].map((j) => good(2, j)) }] }) : items(asked(r))));
    await runComment(id, {}, { getPool: () => pool });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(asked(reqOf(generate, 1))).toEqual([1]);
    expect(await countBySeg(id)).toEqual({ 1: 3, 2: 3 });
  });

  it('a retry that still fails stores the options with their problems flagged', async () => {
    const { id } = await setup(2);
    const { pool, generate } = fakePool((r) => items(asked(r), 3, (i, j) => (i === 1 && j === 3 ? tooLong(i, j) : i === 1 && j === 2 ? { ...good(i, 1), reasoning: 'dup' } : good(i, j))));
    const r = await runComment(id, {}, { getPool: () => pool });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ retried: 1, problems: 3 });
    const rows = (await opts(id)).filter((x) => x.idx === 1);
    expect(rows.map((x) => x.problems)).toEqual([['duplicate_anchor'], ['duplicate_anchor'], ['too_long_es']]);
    expect((await opts(id)).filter((x) => x.idx === 2).every((x) => x.problems.length === 0)).toBe(true);
  });

  it('malformed JSON fails the job and stores nothing for that batch', async () => {
    const { id } = await setup(7);
    const { pool } = fakePool((r, n) => (n === 2 ? '{"items": [' : items(asked(r))));
    await expect(runComment(id, {}, { getPool: () => pool })).rejects.toThrow(CommentParseError);
    expect(await countBySeg(id)).toEqual({ 1: 3, 2: 3, 3: 3, 4: 3, 5: 3 });
    expect(await status(id)).toBe('described');
  });

  it('a response that does not match the schema fails the job', async () => {
    const { id } = await setup(2);
    const { pool } = fakePool(() => JSON.stringify({ items: [{ idx: 1, options: [{ reasoning: 1 }] }] }));
    await expect(runComment(id, {}, { getPool: () => pool })).rejects.toThrow(CommentParseError);
    expect(await countBySeg(id)).toEqual({});
  });

  it('fewer segments than requested fails the job', async () => {
    const { id } = await setup(3);
    const { pool } = fakePool((r) => items(asked(r).slice(0, 2)));
    await expect(runComment(id, {}, { getPool: () => pool })).rejects.toThrow(/missing situation 3/);
    expect(await countBySeg(id)).toEqual({});
  });

  it('a retry response missing a segment fails the job too', async () => {
    const { id } = await setup(2);
    const { pool } = fakePool((r, n) => (n === 1 ? items(asked(r), 3, (i, j) => (i === 2 ? tooLong(i, j) : good(i, j))) : JSON.stringify({ items: [] })));
    await expect(runComment(id, {}, { getPool: () => pool })).rejects.toThrow(/missing situation 2/);
    expect(await countBySeg(id)).toEqual({});
  });

  it('an empty first answer and an empty retry leave existing options and flags untouched', async () => {
    const { id } = await setup(2);
    for (let j = 1; j <= 3; j++) await addOption(id, 1, j, { tag: 'old' });
    await query('UPDATE segments SET comments_stale = true, stale = true WHERE project_id=$1 AND idx=1', [id]);
    const { pool, generate } = fakePool((r) => JSON.stringify({ items: asked(r).map((i) => ({ idx: i, options: i === 1 ? [] : [1, 2, 3].map((j) => good(i, j)) })) }));
    const r = await runComment(id, {}, { getPool: () => pool });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ generated: 1, failedSegments: 1, partialSegments: 0, retried: 1 });
    expect((await opts(id)).filter((x) => x.idx === 1).map((x) => x.anchor_vi)).toEqual(['con mèo 1x1old', 'con mèo 1x2old', 'con mèo 1x3old']);
    expect(await flags(id)).toEqual([[1, true, true], [2, false, false]]);
  });

  it('a retry with fewer options than the first answer keeps the first answer', async () => {
    const { id } = await setup(1);
    const { pool } = fakePool((r, n) => (n === 1 ? items(asked(r), 3, (i, j) => (j === 3 ? tooLong(i, j) : good(i, j))) : items(asked(r), 1, (i, j) => good(i, j, 'r'))));
    const r = await runComment(id, {}, { getPool: () => pool });
    expect(r).toMatchObject({ generated: 1, failedSegments: 0, problems: 1 });
    expect((await opts(id)).map((x) => [x.anchor_vi, x.problems])).toEqual([['con mèo 1x1', []], ['con mèo 1x2', []], ['con mèo 1x3', ['too_long_es']]]);
  });

  it('fewer new options than needed keeps the old options and counts the segment as failed', async () => {
    const { id } = await setup(2);
    for (let j = 1; j <= 3; j++) await addOption(id, 1, j, { tag: 'old' });
    await query('UPDATE segments SET comments_stale = true WHERE project_id=$1 AND idx=1', [id]);
    const { pool, generate } = fakePool((r) => JSON.stringify({ items: asked(r).map((i) => ({ idx: i, options: [1, 2, 3].slice(0, i === 1 ? 2 : 3).map((j) => good(i, j)) })) }));
    const r = await runComment(id, {}, { getPool: () => pool });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ generated: 1, failedSegments: 1, partialSegments: 0 });
    expect((await opts(id)).filter((x) => x.idx === 1).map((x) => x.anchor_vi)).toEqual(['con mèo 1x1old', 'con mèo 1x2old', 'con mèo 1x3old']);
    expect((await flags(id))[0]).toEqual([1, false, true]);
    expect(await countBySeg(id)).toEqual({ 1: 3, 2: 3 });
  });

  it('a first generation with fewer options than needed stores them flagged too_few_options and keeps comments_stale', async () => {
    const { id } = await setup(2);
    await query('UPDATE segments SET comments_stale = true WHERE project_id=$1 AND idx=1', [id]);
    const { pool, generate } = fakePool((r) => JSON.stringify({ items: asked(r).map((i) => ({ idx: i, options: [1, 2, 3].slice(0, i === 1 ? 2 : 3).map((j) => good(i, j)) })) }));
    const r = await runComment(id, {}, { getPool: () => pool });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ generated: 1, partialSegments: 1, failedSegments: 0, problems: 2 });
    const rows = await opts(id);
    expect(rows.filter((x) => x.idx === 1).map((x) => [x.option_no, x.anchor_vi, x.problems])).toEqual([
      [1, 'con mèo 1x1', ['too_few_options']],
      [2, 'con mèo 1x2', ['too_few_options']],
    ]);
    expect(rows.filter((x) => x.idx === 2).every((x) => x.problems.length === 0)).toBe(true);
    expect(await flags(id)).toEqual([[1, false, true], [2, false, false]]);
  });

  it('a partial first generation is numbered after edited options', async () => {
    const { id } = await setup(1);
    await addOption(id, 1, 1, { edited: true, tag: 'mine' });
    const { pool } = fakePool((r) => items(asked(r), 1));
    const r = await runComment(id, { force: true }, { getPool: () => pool });
    expect(r).toMatchObject({ partialSegments: 1, failedSegments: 0 });
    expect((await opts(id)).map((x) => [x.option_no, x.edited, x.problems])).toEqual([[1, true, []], [2, false, ['too_few_options']]]);
  });

  it('items for situations that were not requested are ignored', async () => {
    const { id } = await setup(2);
    const { pool, generate } = fakePool((r) => items([...asked(r), 9, 1]));
    await runComment(id, {}, { getPool: () => pool });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(await countBySeg(id)).toEqual({ 1: 3, 2: 3 });
  });
});

describe('runComment targets and edits', () => {
  it('default run skips segments that already have fresh options, regenerates comments_stale ones, and counts empty descriptions', async () => {
    const { id } = await setup(4, { empty: [4] });
    for (const i of [1, 2]) for (let j = 1; j <= 3; j++) await addOption(id, i, j, { tag: 'old' });
    await query('UPDATE segments SET stale = true WHERE project_id=$1 AND idx=1', [id]); // description staleness alone does not retarget
    await query('UPDATE segments SET comments_stale = true, stale = true WHERE project_id=$1 AND idx=2', [id]);
    const { pool, generate } = fakePool();
    const r = await runComment(id, {}, { getPool: () => pool });
    expect(asked(reqOf(generate, 0))).toEqual([2, 3]);
    expect(r).toMatchObject({ generated: 2, skippedEmpty: 1, failedSegments: 0 });
    const rows = await opts(id);
    expect(rows.filter((x) => x.idx === 1).map((x) => x.anchor_vi)).toEqual(['con mèo 1x1old', 'con mèo 1x2old', 'con mèo 1x3old']);
    expect(rows.filter((x) => x.idx === 2).map((x) => x.anchor_vi)).toEqual(['con mèo 2x1', 'con mèo 2x2', 'con mèo 2x3']);
    // comment generation clears comments_stale only; stale belongs to describe
    expect(await flags(id)).toEqual([[1, true, false], [2, true, false], [3, false, false], [4, false, false]]);
  });

  it('merge, then re-describe, then a default comment run targets the merged segment', async () => {
    const { id } = await setup(3);
    const { pool } = fakePool();
    await runComment(id, {}, { getPool: () => pool });
    expect((await flags(id)).every((f) => f[2] === false)).toBe(true);
    await applySegmentOp(id, { op: 'merge', idx: 1, expect: { startSec: 0, endSec: 10 } });
    const dp = { generate: vi.fn(async () => ({ text: JSON.stringify({ descriptions: [{ idx: 1, text: 'gộp' }, { idx: 2, text: 'mô tả 3' }] }), inputTokens: 1, outputTokens: 1, apiKeyId: 1 })) };
    await runDescribe(id, {}, { getPool: () => dp as unknown as GeminiPool });
    const { pool: p2, generate } = fakePool();
    await runComment(id, {}, { getPool: () => p2 });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(asked(reqOf(generate, 0))).toEqual([1]);
    expect((await flags(id)).map((f) => f[2])).toEqual([false, false]);
  });

  it('force regenerates every described segment', async () => {
    const { id } = await setup(3);
    for (let j = 1; j <= 3; j++) await addOption(id, 1, j, { tag: 'old' });
    const { pool, generate } = fakePool();
    await runComment(id, { force: true }, { getPool: () => pool });
    expect(asked(reqOf(generate, 0))).toEqual([1, 2, 3]);
    expect((await opts(id)).filter((x) => x.idx === 1).map((x) => x.anchor_vi)).toEqual(['con mèo 1x1', 'con mèo 1x2', 'con mèo 1x3']);
  });

  it('nothing to do makes no call and leaves the status alone', async () => {
    const { id } = await setup(2, { empty: [1, 2] });
    const { pool, generate } = fakePool();
    expect(await runComment(id, {}, { getPool: () => pool })).toMatchObject({ generated: 0, skippedEmpty: 2 });
    expect(generate).not.toHaveBeenCalled();
    expect(await status(id)).toBe('described');
  });

  it('edited options are preserved (and stay selected); new options are numbered after them and not selected', async () => {
    const { id } = await setup(2);
    await addOption(id, 1, 1, { tag: 'old' });
    await addOption(id, 1, 2, { edited: true, selected: true, tag: 'mine' });
    await addOption(id, 1, 3, { tag: 'old' });
    await addOption(id, 2, 1, { selected: true, tag: 'old' });
    const { pool, generate } = fakePool();
    await runComment(id, { force: true }, { getPool: () => pool });
    expect(asked(reqOf(generate, 0))).toEqual([1, 2]);
    const rows = await opts(id);
    expect(rows.filter((x) => x.idx === 1).map((x) => [x.option_no, x.anchor_vi, x.edited, x.selected])).toEqual([
      [2, 'con mèo 1x2mine', true, true],
      [3, 'con mèo 1x1', false, false],
      [4, 'con mèo 1x2', false, false],
    ]);
    // a selected but unedited option is replaced; nothing is auto-selected
    expect(rows.filter((x) => x.idx === 2).map((x) => [x.option_no, x.selected])).toEqual([[1, false], [2, false], [3, false]]);
  });

  it('a segment whose edited options already reach the option count is not regenerated', async () => {
    const { id } = await setup(2);
    for (let j = 1; j <= 3; j++) await addOption(id, 1, j, { edited: true, tag: 'mine' });
    const { pool, generate } = fakePool();
    await runComment(id, { force: true }, { getPool: () => pool });
    expect(asked(reqOf(generate, 0))).toEqual([2]);
    expect((await opts(id)).filter((x) => x.idx === 1).every((x) => x.edited)).toBe(true);
  });

  it('unknown onlySegmentIdx throws', async () => {
    const { id } = await setup(2);
    await expect(runComment(id, { onlySegmentIdx: 5 }, { getPool: () => fakePool().pool })).rejects.toThrow(/segment 5 not found/);
  });
});

describe('runComment concurrency and status', () => {
  it.each([
    ['description edit', (id: number) => query("UPDATE segments SET description='khác', description_edited=true WHERE project_id=$1 AND idx=2", [id])],
    ['merge', (id: number) => applySegmentOp(id, { op: 'merge', idx: 1, expect: { startSec: 0, endSec: 10 } })],
    ['setStart', (id: number) => applySegmentOp(id, { op: 'setStart', idx: 2, startSec: 12, expect: { startSec: 10, endSec: 20 } })],
  ])('a %s during the Gemini call fails the batch and saves nothing', async (_n, op) => {
    const { id } = await setup(3);
    const { pool } = fakePool(async (r) => {
      await op(id);
      return items(asked(r));
    });
    await expect(runComment(id, {}, { getPool: () => pool })).rejects.toThrow('segments changed during comment');
    expect(await countBySeg(id)).toEqual({});
    expect(await status(id)).toBe('described');
  });

  it('is commenting during the call and commented after', async () => {
    const { id } = await setup(1);
    const seen: string[] = [];
    const { pool } = fakePool(async (r) => {
      seen.push(await status(id));
      return items(asked(r));
    });
    await runComment(id, {}, { getPool: () => pool });
    expect(seen).toEqual(['commenting']);
    expect(await status(id)).toBe('commented');
  });

  it.each([
    ['described', 'commented'],
    ['commented', 'commented'],
    ['commenting', 'commented'],
    ['ready_for_edit', 'ready_for_edit'],
    ['exported', 'exported'],
  ])('success from %s ends as %s', async (from, to) => {
    const { id } = await setup(1, { status: from });
    await runComment(id, {}, { getPool: () => fakePool().pool });
    expect(await status(id)).toBe(to);
  });

  it.each([
    ['described', 'described'],
    ['commented', 'commented'],
    ['commenting', 'described'],
  ])('failure from %s restores %s', async (from, to) => {
    const { id } = await setup(1, { status: from });
    await expect(runComment(id, {}, { getPool: () => fakePool(() => 'nope').pool })).rejects.toThrow();
    expect(await status(id)).toBe(to);
  });

  it('a status changed by someone else during the run is not overwritten', async () => {
    const { id } = await setup(1);
    const { pool } = fakePool(async (r) => {
      await query("UPDATE projects SET status='describing' WHERE id=$1", [id]);
      return items(asked(r));
    });
    await runComment(id, {}, { getPool: () => pool });
    expect(await status(id)).toBe('describing');
  });
});

describe('comment handler', () => {
  it('runs via the queue, reports progress and logs counts without texts', async () => {
    const { id } = await setup(7, { empty: [7] });
    const { pool } = fakePool((r, n) => items(asked(r), 3, (i, j) => (n === 1 && i === 1 && j === 1 ? tooLong(i, j) : good(i, j))));
    registerHandler('comment', createCommentHandler({ getPool: () => pool }));
    await enqueue('comment', id, {});
    await processOne();
    const [j] = await query<any>('SELECT status, progress FROM jobs WHERE project_id=$1', [id]);
    expect(j).toMatchObject({ status: 'done', progress: 100 });
    const [l] = await query<any>("SELECT detail FROM activity_logs WHERE action='project.comment'");
    expect(l.detail).toEqual({ generated: 6, skippedEmpty: 1, retried: 1, problems: 0, failedSegments: 0, partialSegments: 0 });
    expect(JSON.stringify(l.detail)).not.toContain('mèo');
  });

  it('logs failedSegments when a segment gets no usable options', async () => {
    const { id } = await setup(2);
    const { pool } = fakePool((r) => JSON.stringify({ items: asked(r).map((i) => ({ idx: i, options: i === 2 ? [] : [1, 2, 3].map((j) => good(i, j)) })) }));
    registerHandler('comment', createCommentHandler({ getPool: () => pool }));
    await enqueue('comment', id, {});
    await processOne();
    const [l] = await query<any>("SELECT detail FROM activity_logs WHERE action='project.comment'");
    expect(l.detail).toEqual({ generated: 1, skippedEmpty: 0, retried: 1, problems: 0, failedSegments: 1, partialSegments: 0 });
  });

  it('logs partialSegments for a first generation with too few options', async () => {
    const { id } = await setup(1);
    const { pool } = fakePool((r) => items(asked(r), 2));
    registerHandler('comment', createCommentHandler({ getPool: () => pool }));
    await enqueue('comment', id, {});
    await processOne();
    const [l] = await query<any>("SELECT detail FROM activity_logs WHERE action='project.comment'");
    expect(l.detail).toEqual({ generated: 0, skippedEmpty: 0, retried: 1, problems: 2, failedSegments: 0, partialSegments: 1 });
  });

  it('passes onlySegmentIdx and force from the payload and fails the job on a bad response', async () => {
    const { id } = await setup(3);
    const { pool, generate } = fakePool(() => 'garbage output');
    registerHandler('comment', createCommentHandler({ getPool: () => pool }));
    await enqueue('comment', id, { onlySegmentIdx: 2, force: true });
    await processOne();
    expect(asked(reqOf(generate, 0))).toEqual([2]);
    const [j] = await query<any>('SELECT status, error FROM jobs WHERE project_id=$1', [id]);
    expect(j.status).toBe('failed');
    expect(j.error).toContain('garbage output');
  });
});

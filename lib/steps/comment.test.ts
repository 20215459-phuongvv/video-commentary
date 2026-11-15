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
import { CommentParseError, runComment, SITUATIONS_HEADER } from './comment';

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

/**
 * withClip mock: immediately calls fn('/tmp/clip-<segIdx>.mp4') without touching the filesystem.
 * The clip path encodes segIdx so tests can assert which segment's clip was sent to Gemini.
 */
const fakeWithClip: typeof import('@/lib/ffmpeg/clip').withClip = (_src, _dir, segIdx, _start, _end, fn) =>
  fn(`/tmp/clip-${segIdx}.mp4`);

/** Extracts the situation number from a request's SITUATIONS part (parts[2]). */
const askedIdx = (req: GenerateRequest): number => {
  const p = req.parts[2] as { text: string };
  expect(p.text.startsWith(SITUATIONS_HEADER)).toBe(true);
  const m = [...p.text.matchAll(/^(\d+): /gm)];
  expect(m).toHaveLength(1); // each clip contains exactly 1 segment
  return Number(m[0][1]);
};

const items1 = (idx: number, k = 3, mk: (i: number, j: number) => Opt = good) =>
  JSON.stringify({ items: [{ idx, options: Array.from({ length: k }, (_, j) => mk(idx, j + 1)) }] });

type Responder = (req: GenerateRequest, call: number) => string | Promise<string>;
/** Default responder answers with k=3 good options for whatever segment is in the request. */
const fakePool = (respond: Responder = (r) => items1(askedIdx(r))) => {
  let n = 0;
  const generate = vi.fn(async (req: GenerateRequest, _ctx?: unknown) => ({
    text: await respond(req, ++n),
    inputTokens: 1,
    outputTokens: 1,
    apiKeyId: 1,
  }));
  return { pool: { generate } as unknown as GeminiPool, generate };
};
const reqOf = (g: ReturnType<typeof fakePool>['generate'], call: number) => g.mock.calls[call][0] as GenerateRequest;
const textParts = (r: GenerateRequest) => r.parts.map((p) => ('text' in p ? p.text : null));
const clipIdx = (r: GenerateRequest) => Number(/clip-(\d+)\.mp4$/.exec((r.parts[0] as any).localPath)?.[1]);

/** deps shorthand: inject pool + fakeWithClip */
const deps = (pool: GeminiPool) => ({ getPool: () => pool, withClip: fakeWithClip });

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
const segId = async (id: number, idx: number) =>
  Number((await query<{ id: number }>('SELECT id FROM segments WHERE project_id=$1 AND idx=$2', [id, idx]))[0].id);
const opts = (id: number) =>
  query<any>(
    `SELECT s.idx, o.option_no, o.selected, o.edited, o.anchor_vi, o.reasoning, o.text_es, o.problems
     FROM comment_options o JOIN segments s ON s.id = o.segment_id
     WHERE s.project_id = $1 ORDER BY s.idx, o.option_no`,
    [id],
  );
const countBySeg = async (id: number) => {
  const m: Record<number, number> = {};
  for (const r of await opts(id)) m[r.idx] = (m[r.idx] ?? 0) + 1;
  return m;
};
const flags = async (id: number) =>
  (await query<any>('SELECT idx, stale, comments_stale FROM segments WHERE project_id=$1 ORDER BY idx', [id])).map(
    (r: any) => [r.idx, r.stale, r.comments_stale],
  );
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
    expect(commentResponseSchema.safeParse(JSON.parse(items1(1))).success).toBe(true);
    const bad = { items: [{ idx: 1, options: [{ reasoning: 'r', anchors: { vi: 'a', es: 'b' }, text: { vi: 'a', es: 'b', pt: 'c' } }] }] };
    expect(commentResponseSchema.safeParse(bad).success).toBe(false);
  });
});

describe('runComment prompt and structure', () => {
  it('sends one clip per segment; each call has video+prompt+situation+instruction', async () => {
    const { id, uid } = await setup(3);
    const { pool, generate } = fakePool();
    const r = await runComment(id, {}, deps(pool));
    expect(r).toMatchObject({ generated: 3, skippedEmpty: 0, retried: 0, problems: 0, failedSegments: 0 });
    // 3 Gemini calls — one per segment
    expect(generate).toHaveBeenCalledTimes(3);
    // Each call gets its own clip
    const clips = generate.mock.calls.map((c) => clipIdx(c[0] as GenerateRequest));
    expect(clips.sort((a, b) => a - b)).toEqual([1, 2, 3]);
    // Check structure of the first call
    const req0 = reqOf(generate, 0);
    expect(req0.parts[0]).toMatchObject({ localPath: expect.stringMatching(/clip-\d+\.mp4$/) });
    expect(textParts(req0)[1]).toBe(promptFile);
    expect(textParts(req0)[2]).toMatch(new RegExp(`^${SITUATIONS_HEADER.replace(/[()]/g, '\\$&')}`));
    expect(textParts(req0)[3]).toMatch(/exactly 3 options/);
    expect(req0.parts).toHaveLength(4); // no context
    expect(req0.responseSchema).toBeTruthy();
    expect(generate.mock.calls[0][1]).toEqual({ userId: uid, projectId: id });
    expect(await status(id)).toBe('commented');
  });

  it('situation text contains the segment description without timestamp', async () => {
    const { id } = await setup(2);
    const { pool, generate } = fakePool();
    await runComment(id, {}, deps(pool));
    const req = generate.mock.calls.find((c) => clipIdx(c[0] as GenerateRequest) === 2)![0] as GenerateRequest;
    const sit = textParts(req)[2]!;
    expect(sit).toContain('2: mô tả 2');
    // No timestamp in situation text
    expect(sit).not.toMatch(/\d\d:\d\d/);
  });

  it('option count 5 produces 5 options per segment', async () => {
    const { id } = await setup(2);
    await setSetting('optionCount', 5);
    const { pool, generate } = fakePool((r) => items1(askedIdx(r), 5));
    await runComment(id, {}, deps(pool));
    expect(textParts(reqOf(generate, 0)).at(-1)).toMatch(/exactly 5 options/);
    expect(await countBySeg(id)).toEqual({ 1: 5, 2: 5 });
  });

  it.each([2, 6, 3.5, 'x'])('option count %s in settings falls back to 3', async (k) => {
    const { id } = await setup(2);
    await setSetting('optionCount', k);
    const { pool, generate } = fakePool((r) => items1(askedIdx(r), 3));
    await runComment(id, {}, deps(pool));
    expect(generate).toHaveBeenCalled();
    expect(await countBySeg(id)).toEqual({ 1: 3, 2: 3 });
  });
});

describe('runComment validation and retry', () => {
  it('a validation failure triggers exactly one retry per failing segment', async () => {
    const { id } = await setup(2);
    // Track per-segment call count to simulate: seg2 first call → too-long; seg2 retry → good
    const callCount: Record<number, number> = {};
    const { pool, generate } = fakePool((r) => {
      const idx = askedIdx(r);
      callCount[idx] = (callCount[idx] ?? 0) + 1;
      if (idx === 2 && callCount[idx] === 1) return items1(idx, 3, (i, j) => (j === 2 ? tooLong(i, j) : good(i, j)));
      return items1(idx);
    });
    const r = await runComment(id, {}, deps(pool));
    // 2 segments + 1 retry for segment 2 = 3 calls total
    expect(generate).toHaveBeenCalledTimes(3);
    expect(r).toMatchObject({ generated: 2, retried: 1, problems: 0 });
    expect(await countBySeg(id)).toEqual({ 1: 3, 2: 3 });
  });

  it('a wrong number of options triggers a retry', async () => {
    const { id } = await setup(2);
    let firstSeg1Call = true;
    const { pool, generate } = fakePool((r) => {
      const idx = askedIdx(r);
      if (idx === 1 && firstSeg1Call) { firstSeg1Call = false; return JSON.stringify({ items: [{ idx, options: [good(idx, 1), good(idx, 2)] }] }); }
      return items1(idx);
    });
    await runComment(id, {}, deps(pool));
    expect(generate).toHaveBeenCalledTimes(3); // seg1 + retry seg1 + seg2
    expect(await countBySeg(id)).toEqual({ 1: 3, 2: 3 });
  });

  it('a retry that still fails stores the options with their problems flagged', async () => {
    const { id } = await setup(1);
    // Both attempts return a too-long option
    const { pool, generate } = fakePool((r) => items1(askedIdx(r), 3, (i, j) => (j === 3 ? tooLong(i, j) : good(i, j))));
    const r = await runComment(id, {}, deps(pool));
    expect(generate).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ retried: 1, problems: 1 });
    const rows = await opts(id);
    expect(rows.map((x) => x.problems)).toEqual([[], [], ['too_long_es']]);
  });

  it('malformed JSON on the first call triggers a retry; malformed retry fails the whole run', async () => {
    const { id } = await setup(1);
    const { pool } = fakePool(() => '{"items": [');
    await expect(runComment(id, {}, deps(pool))).rejects.toThrow(CommentParseError);
    expect(await countBySeg(id)).toEqual({});
    expect(await status(id)).toBe('described');
  });

  it('a response that does not match the schema fails the job', async () => {
    const { id } = await setup(1);
    const { pool } = fakePool(() => JSON.stringify({ items: [{ idx: 1, options: [{ reasoning: 1 }] }] }));
    await expect(runComment(id, {}, deps(pool))).rejects.toThrow(CommentParseError);
    expect(await countBySeg(id)).toEqual({});
  });

  it('an empty first answer (no options) and an empty retry leave existing options and counts as failedSegment', async () => {
    const { id } = await setup(2);
    for (let j = 1; j <= 3; j++) await addOption(id, 1, j, { tag: 'old' });
    await query('UPDATE segments SET comments_stale = true WHERE project_id=$1 AND idx=1', [id]);
    const { pool, generate } = fakePool((r) => {
      const idx = askedIdx(r);
      return JSON.stringify({ items: [{ idx, options: idx === 1 ? [] : [1, 2, 3].map((j) => good(idx, j)) }] });
    });
    const r = await runComment(id, {}, deps(pool));
    expect(generate).toHaveBeenCalledTimes(3); // seg1 + retry seg1 + seg2
    expect(r).toMatchObject({ generated: 1, failedSegments: 1, retried: 1 });
    expect((await opts(id)).filter((x) => x.idx === 1).map((x) => x.anchor_vi)).toEqual(['con mèo 1x1old', 'con mèo 1x2old', 'con mèo 1x3old']);
  });

  it('a retry with fewer options than the first keeps the first answer', async () => {
    const { id } = await setup(1);
    let firstCall = true;
    const { pool } = fakePool((r) => {
      const idx = askedIdx(r);
      if (firstCall) { firstCall = false; return items1(idx, 3, (i, j) => (j === 3 ? tooLong(i, j) : good(i, j))); }
      return items1(idx, 1, (i, j) => good(i, j, 'r'));
    });
    const r = await runComment(id, {}, deps(pool));
    expect(r).toMatchObject({ generated: 1, failedSegments: 0, problems: 1 });
    expect((await opts(id)).map((x) => [x.anchor_vi, x.problems])).toEqual([['con mèo 1x1', []], ['con mèo 1x2', []], ['con mèo 1x3', ['too_long_es']]]);
  });

  it('fewer new options than needed keeps old options and counts segment as failed', async () => {
    const { id } = await setup(2);
    for (let j = 1; j <= 3; j++) await addOption(id, 1, j, { tag: 'old' });
    await query('UPDATE segments SET comments_stale = true WHERE project_id=$1 AND idx=1', [id]);
    // Always returns 2 options for seg1 (needs 3), 3 for seg2
    const { pool, generate } = fakePool((r) => {
      const idx = askedIdx(r);
      return JSON.stringify({ items: [{ idx, options: [1, 2, 3].slice(0, idx === 1 ? 2 : 3).map((j) => good(idx, j)) }] });
    });
    const r = await runComment(id, {}, deps(pool));
    expect(generate).toHaveBeenCalledTimes(3); // seg1 + retry seg1 + seg2
    expect(r).toMatchObject({ generated: 1, failedSegments: 1 });
    expect((await opts(id)).filter((x) => x.idx === 1).map((x) => x.anchor_vi)).toEqual(['con mèo 1x1old', 'con mèo 1x2old', 'con mèo 1x3old']);
    expect(await countBySeg(id)).toEqual({ 1: 3, 2: 3 });
  });

  it('a first generation with fewer options stores them flagged too_few_options', async () => {
    const { id } = await setup(2);
    await query('UPDATE segments SET comments_stale = true WHERE project_id=$1 AND idx=1', [id]);
    const { pool, generate } = fakePool((r) => {
      const idx = askedIdx(r);
      return JSON.stringify({ items: [{ idx, options: [1, 2, 3].slice(0, idx === 1 ? 2 : 3).map((j) => good(idx, j)) }] });
    });
    const r = await runComment(id, {}, deps(pool));
    expect(generate).toHaveBeenCalledTimes(3);
    expect(r).toMatchObject({ generated: 1, partialSegments: 1, failedSegments: 0, problems: 2 });
    const rows = await opts(id);
    expect(rows.filter((x) => x.idx === 1).map((x) => [x.option_no, x.anchor_vi, x.problems])).toEqual([
      [1, 'con mèo 1x1', ['too_few_options']],
      [2, 'con mèo 1x2', ['too_few_options']],
    ]);
    expect(rows.filter((x) => x.idx === 2).every((x: any) => x.problems.length === 0)).toBe(true);
    expect(await flags(id)).toEqual([[1, false, true], [2, false, false]]);
  });

  it('a partial first generation is numbered after edited options', async () => {
    const { id } = await setup(1);
    await addOption(id, 1, 1, { edited: true, tag: 'mine' });
    const { pool } = fakePool((r) => items1(askedIdx(r), 1));
    const r = await runComment(id, { force: true }, deps(pool));
    expect(r).toMatchObject({ partialSegments: 1, failedSegments: 0 });
    expect((await opts(id)).map((x) => [x.option_no, x.edited, x.problems])).toEqual([[1, true, []], [2, false, ['too_few_options']]]);
  });

  it('items for situations not requested are ignored', async () => {
    const { id } = await setup(1);
    // Returns extra idx 9 alongside the real one
    const { pool, generate } = fakePool((r) => {
      const idx = askedIdx(r);
      return JSON.stringify({ items: [{ idx, options: [1, 2, 3].map((j) => good(idx, j)) }, { idx: 9, options: [1, 2, 3].map((j) => good(9, j)) }] });
    });
    await runComment(id, {}, deps(pool));
    expect(generate).toHaveBeenCalledTimes(1);
    expect(await countBySeg(id)).toEqual({ 1: 3 });
  });
});

describe('runComment targets and edits', () => {
  it('skips segments that already have fresh options; regenerates comments_stale ones; counts empty descriptions', async () => {
    const { id } = await setup(4, { empty: [4] });
    for (const i of [1, 2]) for (let j = 1; j <= 3; j++) await addOption(id, i, j, { tag: 'old' });
    await query('UPDATE segments SET stale = true WHERE project_id=$1 AND idx=1', [id]);
    await query('UPDATE segments SET comments_stale = true, stale = true WHERE project_id=$1 AND idx=2', [id]);
    const { pool, generate } = fakePool();
    const r = await runComment(id, {}, deps(pool));
    // segments 2 (stale) and 3 (no options) are targeted; 1 (fresh) and 4 (empty) are skipped
    const generated = generate.mock.calls.map((c) => clipIdx(c[0] as GenerateRequest));
    expect(generated.sort((a, b) => a - b)).toEqual([2, 3]);
    expect(r).toMatchObject({ generated: 2, skippedEmpty: 1, failedSegments: 0 });
    expect((await opts(id)).filter((x: any) => x.idx === 1).map((x: any) => x.anchor_vi)).toEqual(['con mèo 1x1old', 'con mèo 1x2old', 'con mèo 1x3old']);
    expect(await flags(id)).toEqual([[1, true, false], [2, true, false], [3, false, false], [4, false, false]]);
  });

  it('merge → re-describe → default comment run targets only the merged segment', async () => {
    const { id } = await setup(3);
    await runComment(id, {}, deps(fakePool().pool));
    expect((await flags(id)).every((f: any) => f[2] === false)).toBe(true);
    await applySegmentOp(id, { op: 'merge', idx: 1, expect: { startSec: 0, endSec: 10 } });
    // After merge there are 2 segments: idx 1 (merged) and idx 2 (was idx 3).
    // Each describe call now gets one segment clip; responder maps idx → description.
    const descMap: Record<number, string> = { 1: 'gộp', 2: 'mô tả 3' };
    const dp = {
      generate: vi.fn(async (req: any) => {
        const clipPath: string = req.parts[0]?.localPath ?? '';
        const m = /clip-(\d+)\.mp4$/.exec(clipPath);
        const segIdx = m ? Number(m[1]) : 1;
        const text = JSON.stringify({ descriptions: [{ idx: segIdx, text: descMap[segIdx] ?? `mô tả ${segIdx}` }] });
        return { text, inputTokens: 1, outputTokens: 1, apiKeyId: 1 };
      }),
    };
    const fakeWithClipForDescribe: typeof fakeWithClip = (_src, _dir, segIdx, _start, _end, fn) =>
      fn(`/tmp/clip-${segIdx}.mp4`);
    await runDescribe(id, {}, { getPool: () => dp as unknown as GeminiPool, withClip: fakeWithClipForDescribe });
    const { pool: p2, generate } = fakePool();
    await runComment(id, {}, deps(p2));
    expect(generate).toHaveBeenCalledTimes(1);
    expect(clipIdx(reqOf(generate, 0))).toBe(1);
    expect((await flags(id)).map((f: any) => f[2])).toEqual([false, false]);
  });

  it('force regenerates every described segment', async () => {
    const { id } = await setup(3);
    for (let j = 1; j <= 3; j++) await addOption(id, 1, j, { tag: 'old' });
    const { pool, generate } = fakePool();
    await runComment(id, { force: true }, deps(pool));
    const generated = generate.mock.calls.map((c) => clipIdx(c[0] as GenerateRequest));
    expect(generated.sort((a, b) => a - b)).toEqual([1, 2, 3]);
    expect((await opts(id)).filter((x: any) => x.idx === 1).map((x: any) => x.anchor_vi)).toEqual(['con mèo 1x1', 'con mèo 1x2', 'con mèo 1x3']);
  });

  it('nothing to do makes no call and leaves the status alone', async () => {
    const { id } = await setup(2, { empty: [1, 2] });
    const { pool, generate } = fakePool();
    expect(await runComment(id, {}, deps(pool))).toMatchObject({ generated: 0, skippedEmpty: 2 });
    expect(generate).not.toHaveBeenCalled();
    expect(await status(id)).toBe('described');
  });

  it('edited options are preserved; new options are numbered after them', async () => {
    const { id } = await setup(1);
    await addOption(id, 1, 1, { tag: 'old' });
    await addOption(id, 1, 2, { edited: true, selected: true, tag: 'mine' });
    await addOption(id, 1, 3, { tag: 'old' });
    const { pool, generate } = fakePool();
    await runComment(id, { force: true }, deps(pool));
    expect(generate).toHaveBeenCalledTimes(1);
    const rows = await opts(id);
    expect(rows.map((x: any) => [x.option_no, x.anchor_vi, x.edited, x.selected])).toEqual([
      [2, 'con mèo 1x2mine', true, true],
      [3, 'con mèo 1x1', false, false],
      [4, 'con mèo 1x2', false, false],
    ]);
  });

  it('a segment whose edited options already reach the option count is not regenerated', async () => {
    const { id } = await setup(2);
    for (let j = 1; j <= 3; j++) await addOption(id, 1, j, { edited: true, tag: 'mine' });
    const { pool, generate } = fakePool();
    await runComment(id, { force: true }, deps(pool));
    // Only segment 2 is called
    expect(generate).toHaveBeenCalledTimes(1);
    expect(clipIdx(reqOf(generate, 0))).toBe(2);
    expect((await opts(id)).filter((x: any) => x.idx === 1).every((x: any) => x.edited)).toBe(true);
  });

  it('unknown onlySegmentIdx throws', async () => {
    const { id } = await setup(2);
    await expect(runComment(id, { onlySegmentIdx: 5 }, deps(fakePool().pool))).rejects.toThrow(/segment 5 not found/);
  });

  it('onlySegmentIdx sends only the targeted clip', async () => {
    const { id } = await setup(3);
    const { pool, generate } = fakePool();
    await runComment(id, { onlySegmentIdx: 2 }, deps(pool));
    expect(generate).toHaveBeenCalledTimes(1);
    expect(clipIdx(reqOf(generate, 0))).toBe(2);
  });
});

describe('runComment concurrency and status', () => {
  it.each([
    ['description edit', (id: number) => query("UPDATE segments SET description='khác', description_edited=true WHERE project_id=$1 AND idx=2", [id])],
    ['merge', (id: number) => applySegmentOp(id, { op: 'merge', idx: 1, expect: { startSec: 0, endSec: 10 } })],
    ['setStart', (id: number) => applySegmentOp(id, { op: 'setStart', idx: 2, startSec: 12, expect: { startSec: 10, endSec: 20 } })],
  ])('a %s during the Gemini call fails the batch and saves nothing', async (_n, op) => {
    const { id } = await setup(2);
    let opDone = false;
    const { pool } = fakePool(async (r) => {
      if (!opDone) { opDone = true; await op(id); }
      return items1(askedIdx(r));
    });
    await expect(runComment(id, {}, deps(pool))).rejects.toThrow('segments changed during comment');
    expect(await countBySeg(id)).toEqual({});
    expect(await status(id)).toBe('described');
  });

  it('is commenting during the calls and commented after', async () => {
    const { id } = await setup(1);
    const seen: string[] = [];
    const { pool } = fakePool(async (r) => {
      seen.push(await status(id));
      return items1(askedIdx(r));
    });
    await runComment(id, {}, deps(pool));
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
    await runComment(id, {}, deps(fakePool().pool));
    expect(await status(id)).toBe(to);
  });

  it.each([
    ['described', 'described'],
    ['commented', 'commented'],
    ['commenting', 'described'],
  ])('failure from %s restores %s', async (from, to) => {
    const { id } = await setup(1, { status: from });
    await expect(runComment(id, {}, deps(fakePool(() => 'nope').pool))).rejects.toThrow();
    expect(await status(id)).toBe(to);
  });

  it('a status changed by someone else during the run is not overwritten', async () => {
    const { id } = await setup(1);
    const { pool } = fakePool(async (r) => {
      await query("UPDATE projects SET status='describing' WHERE id=$1", [id]);
      return items1(askedIdx(r));
    });
    await runComment(id, {}, deps(pool));
    expect(await status(id)).toBe('describing');
  });
});

describe('comment handler', () => {
  it('runs via the queue, reports progress and logs counts without texts', async () => {
    const { id } = await setup(3, { empty: [3] });
    const { pool } = fakePool((r, n) => {
      const idx = askedIdx(r);
      return items1(idx, 3, (i, j) => (n === 1 && i === 1 && j === 1 ? tooLong(i, j) : good(i, j)));
    });
    registerHandler('comment', createCommentHandler({ getPool: () => pool, withClip: fakeWithClip }));
    await enqueue('comment', id, {});
    await processOne();
    const [j] = await query<any>('SELECT status, progress FROM jobs WHERE project_id=$1', [id]);
    expect(j).toMatchObject({ status: 'done', progress: 100 });
    const [l] = await query<any>("SELECT detail FROM activity_logs WHERE action='project.comment'");
    expect(l.detail).toEqual({ generated: 2, skippedEmpty: 1, retried: 1, problems: 0, failedSegments: 0, partialSegments: 0 });
    expect(JSON.stringify(l.detail)).not.toContain('mèo');
  });

  it('logs failedSegments when a segment gets no usable options', async () => {
    const { id } = await setup(2);
    const { pool } = fakePool((r) => {
      const idx = askedIdx(r);
      return JSON.stringify({ items: [{ idx, options: idx === 2 ? [] : [1, 2, 3].map((j) => good(idx, j)) }] });
    });
    registerHandler('comment', createCommentHandler({ getPool: () => pool, withClip: fakeWithClip }));
    await enqueue('comment', id, {});
    await processOne();
    const [l] = await query<any>("SELECT detail FROM activity_logs WHERE action='project.comment'");
    expect(l.detail).toMatchObject({ generated: 1, failedSegments: 1 });
  });

  it('logs partialSegments for a first generation with too few options', async () => {
    const { id } = await setup(1);
    const { pool } = fakePool((r) => items1(askedIdx(r), 2));
    registerHandler('comment', createCommentHandler({ getPool: () => pool, withClip: fakeWithClip }));
    await enqueue('comment', id, {});
    await processOne();
    const [l] = await query<any>("SELECT detail FROM activity_logs WHERE action='project.comment'");
    expect(l.detail).toMatchObject({ generated: 0, partialSegments: 1 });
  });

  it('passes onlySegmentIdx and force from the payload and fails the job on a bad response', async () => {
    const { id } = await setup(3);
    const { pool, generate } = fakePool(() => 'garbage output');
    registerHandler('comment', createCommentHandler({ getPool: () => pool, withClip: fakeWithClip }));
    await enqueue('comment', id, { onlySegmentIdx: 2, force: true });
    await processOne();
    expect(clipIdx(reqOf(generate, 0))).toBe(2);
    const [j] = await query<any>('SELECT status, error FROM jobs WHERE project_id=$1', [id]);
    expect(j.status).toBe('failed');
    expect(j.error).toContain('garbage output');
  });
});

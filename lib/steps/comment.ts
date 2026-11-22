import { query, tx, type Query } from '@/db/client';
import { getPool, type GeminiPool, type Part } from '@/lib/gemini/pool';
import { getPrompt } from '@/lib/prompts/templates';
import { loadSegments, type SegmentRow } from '@/lib/segments/apply';
import { getValidatedSetting } from '@/lib/settings';
import { pLimit } from '@/lib/concurrency';
import { withClip } from '@/lib/ffmpeg/clip';
import { projectDir } from '@/lib/storage';
import { COMMENT_SCHEMA, commentResponseSchema, type CommentOption } from './commentSchema';
import { validateSegmentOptions } from './validateComment';

export class CommentParseError extends Error {
  name = 'CommentParseError';
}

export const OPTION_COUNT_MIN = 3;
export const OPTION_COUNT_MAX = 5;

// Legacy exports kept for tests that import them directly.
export const BATCH_SIZE = 5;
export const CONTEXT_WINDOW = 5;
export const NEIGHBOURS = 2;

export const SITUATIONS_HEADER = 'The video clip above contains ALL the sub-clips for this situation. Watch the ENTIRE clip — do not stop at the first sub-clip. Create comments that can apply to any of the sub-clips in the clip. Danh sách tình huống:';
export const CONTEXT_HEADER =
  'Comments already used for nearby situations (thinking type, anchor, texts). They are listed only so you avoid them: ' +
  'do NOT repeat their technique, anchor type, humor mechanism or phrasing.';
export const OUTPUT_INSTRUCTION =
  'OUTPUT RULES (these replace the output format in section 11): for every situation listed above write exactly {K} options, ' +
  'each built on a different anchor. Respond only with JSON matching the given schema: ' +
  '{"items":[{"idx":<situation number>,"options":[{"reasoning":"<thinking type>","anchors":{"vi":"...","es":"...","pt":"..."},"text":{"vi":"...","es":"...","pt":"..."}}]}]}. ' +
  '"idx" must equal the situation number. Each text must be at most 17 words in each language (vi, es, pt). ' +
  'Each anchor phrase must appear verbatim in the text of its own language.';
const RETRY_HEADER = 'Your previous answer for these situations failed the automatic checks. Write new options that fix these problems:';

/** Option count from settings: an integer within 3..5; a missing or invalid stored value falls back to 3. */
export const getOptionCount = (): Promise<number> => getValidatedSetting('optionCount');

type OptRow = {
  segment_id: number | string;
  option_no: number;
  selected: boolean;
  edited: boolean;
  reasoning: string | null;
  anchor_vi: string | null;
  anchor_es: string | null;
  anchor_pt: string | null;
  text_vi: string | null;
  text_es: string | null;
  text_pt: string | null;
};
const toOption = (r: OptRow): CommentOption => ({
  reasoning: r.reasoning ?? '',
  anchors: { vi: r.anchor_vi ?? '', es: r.anchor_es ?? '', pt: r.anchor_pt ?? '' },
  text: { vi: r.text_vi ?? '', es: r.text_es ?? '', pt: r.text_pt ?? '' },
});

async function loadOptions(q: Query, projectId: number): Promise<Map<number, OptRow[]>> {
  const rows = await q<OptRow>(
    `SELECT o.segment_id, o.option_no, o.selected, o.edited, o.reasoning, o.anchor_vi, o.anchor_es, o.anchor_pt, o.text_vi, o.text_es, o.text_pt
     FROM comment_options o JOIN segments s ON s.id = o.segment_id WHERE s.project_id = $1 ORDER BY o.segment_id, o.option_no`,
    [projectId],
  );
  const m = new Map<number, OptRow[]>();
  for (const r of rows) {
    const id = Number(r.segment_id);
    m.set(id, [...(m.get(id) ?? []), r]);
  }
  return m;
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Situation text for a single segment — only the index, since Gemini watches the clip directly. */
export function situationsText(segs: SegmentRow[]): string {
  return [SITUATIONS_HEADER, ...segs.map((s) => `${s.idx}`)].join('\n');
}

export function instructionText(k: number, problems?: Map<number, string[]>): string {
  const base = OUTPUT_INSTRUCTION.split('{K}').join(String(k));
  if (!problems?.size) return base;
  return [base, RETRY_HEADER, ...[...problems].map(([idx, p]) => `${idx}: ${p.join('; ')}`)].join('\n');
}

const trimOption = (o: CommentOption): CommentOption => ({
  reasoning: o.reasoning.trim(),
  anchors: { vi: o.anchors.vi.trim(), es: o.anchors.es.trim(), pt: o.anchors.pt.trim() },
  text: { vi: o.text.vi.trim(), es: o.text.es.trim(), pt: o.text.pt.trim() },
});

/** Options per requested situation. Items for other situations are ignored; a missing situation is an error. */
export function parseCommentResponse(text: string, wanted: number[]): Map<number, CommentOption[]> {
  const fail = (why: string) => new CommentParseError(`Could not read comments (${why}). Gemini response: ${text.slice(0, 300)}`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw fail('not valid JSON');
  }
  const r = commentResponseSchema.safeParse(raw);
  if (!r.success) throw fail('does not match the schema');
  const out = new Map<number, CommentOption[]>();
  for (const it of r.data.items) if (wanted.includes(it.idx) && !out.has(it.idx)) out.set(it.idx, it.options.map(trimOption));
  const missing = wanted.filter((i) => !out.has(i));
  if (missing.length) throw fail(`missing situation ${missing.join(', ')}`);
  return out;
}

/**
 * Parses a single-segment comment response.
 * Gemini receives a clip of exactly one segment; it may return any idx value (often 1).
 * We ignore the idx in the response and return the options mapped to `segIdx`.
 */
function parseSingleCommentResponse(text: string, segIdx: number): CommentOption[] {
  const fail = (why: string) => new CommentParseError(`Could not read comments for segment ${segIdx} (${why}). Gemini response: ${text.slice(0, 300)}`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw fail('not valid JSON');
  }
  const r = commentResponseSchema.safeParse(raw);
  if (!r.success) throw fail('does not match the schema');
  if (!r.data.items.length) throw fail('no items in response');
  // Take the first item regardless of its idx value.
  return r.data.items[0].options.map(trimOption);
}

/** Problems that make a segment's answer worth one retry; empty when it passes. */
function segmentIssues(options: CommentOption[], k: number): string[] {
  const issues: string[] = [];
  if (options.length !== k) issues.push(`expected ${k} options, got ${options.length}`);
  validateSegmentOptions(options).forEach((v, i) => {
    if (!v.ok) issues.push(`option ${i + 1}: ${v.problems.join(', ')}`);
  });
  return issues;
}

/** Segments that take part in commenting: excluded ones (intro, outro...) are left out. */
const loadActive = async (q: Query, projectId: number) => (await loadSegments(q, projectId)).filter((s) => !s.excluded);

const structureSig = (l: SegmentRow[]) => l.map((s) => `${s.id}:${s.idx}:${Math.round(s.startSec * 1000)}:${Math.round(s.endSec * 1000)}`).join('|');
const fullSig = (l: SegmentRow[]) => JSON.stringify(l.map((s) => [s.id, s.idx, Math.round(s.startSec * 1000), Math.round(s.endSec * 1000), s.description]));

export type CommentResult = {
  /** Segments that got new options. */
  generated: number;
  /** Targeted segments skipped because their description is empty. */
  skippedEmpty: number;
  /** Targeted segments skipped because their edited options already reach the option count. */
  skippedEdited: number;
  /** Segments sent again after failing validation. */
  retried: number;
  /** Stored options that still have problems. */
  problems: number;
  /** Segments left untouched because Gemini returned fewer options than needed (old options kept). */
  failedSegments: number;
  /** Segments with no earlier options that got fewer options than needed; stored and flagged `too_few_options`. */
  partialSegments: number;
};
export type CommentOpts = { onlySegmentIdx?: number; force?: boolean };
export type CommentDeps = {
  getPool?: () => Pick<GeminiPool, 'generate'>;
  onProgress?: (pct: number) => Promise<void>;
  /** Override for tests: given (proxyPath, clipsDir, segIdx, startSec, endSec, fn) returns fn(clipPath). */
  withClip?: typeof import('@/lib/ffmpeg/clip').withClip;
};

const COMMENTED_FROM = ['described', 'commented', 'commenting'];

/**
 * Error class for ffmpeg/IO failures when cutting a clip.
 * These are caught per-segment and counted as failedSegments.
 * Parse errors (CommentParseError) propagate up to abort the whole job.
 */
class ClipError extends Error {
  name = 'ClipError';
}

/**
 * Calls Gemini with the clip for a single segment and returns options (with one retry on validation failure).
 * Throws CommentParseError on bad Gemini responses (propagates to abort the job).
 */
async function commentOneSegment(
  clipFile: string,
  seg: SegmentRow,
  k: number,
  model: string,
  prompt: string,
  pool: Pick<GeminiPool, 'generate'>,
  ctx: { userId: number; projectId: number },
): Promise<{ options: CommentOption[]; retried: boolean; partial: boolean }> {
  const ask = async (problems?: Map<number, string[]>) => {
    const parts: Part[] = [
      { localPath: clipFile },
      { text: prompt },
      { text: situationsText([seg]) },
      { text: instructionText(k, problems) },
    ];
    const res = await pool.generate({ model, parts, responseSchema: COMMENT_SCHEMA }, ctx);
    return parseSingleCommentResponse(res.text, seg.idx);
  };

  const first = await ask();
  const options = first;
  const issues = segmentIssues(options, k);

  if (!issues.length) return { options, retried: false, partial: false };

  // One retry.
  const retried = await ask(new Map([[seg.idx, issues]]));
  // Keep whichever answer has more options.
  const best = retried.length >= options.length ? retried : options;
  const partial = best.length < k;
  return { options: best, retried: true, partial };
}

export async function runComment(projectId: number, opts: CommentOpts = {}, deps: CommentDeps = {}): Promise<CommentResult> {
  const [p] = await query<{ owner_id: number | string; proxy_path: string | null; status: string }>(
    'SELECT owner_id, proxy_path, status FROM projects WHERE id = $1',
    [projectId],
  );
  if (!p) throw new Error('project not found');
  if (!p.proxy_path) throw new Error('project has no proxy video yet');
  const k = await getOptionCount();
  const segs = await loadActive(query, projectId);
  if (!segs.length) throw new Error('project has no segments');
  const only = opts.onlySegmentIdx;
  if (only !== undefined && !segs.some((s) => s.idx === only)) throw new Error(`segment ${only} not found`);

  const existing = await loadOptions(query, projectId);
  const outdated = new Set(
    (await query<{ id: number | string }>('SELECT id FROM segments WHERE project_id = $1 AND comments_stale', [projectId])).map((r) => Number(r.id)),
  );
  const candidates =
    only !== undefined ? segs.filter((s) => s.idx === only) : segs.filter((s) => opts.force || outdated.has(s.id) || !existing.get(s.id)?.length);
  const described = candidates.filter((s) => s.description.trim() !== '');
  const editedCount = (id: number) => (existing.get(id) ?? []).filter((o) => o.edited).length;
  const targets = described.filter((s) => editedCount(s.id) < k);
  const result: CommentResult = {
    generated: 0,
    skippedEmpty: candidates.length - described.length,
    skippedEdited: described.length - targets.length,
    retried: 0,
    problems: 0,
    failedSegments: 0,
    partialSegments: 0,
  };
  if (!targets.length) return result;

  const structure = structureSig(segs);
  const ctx = { userId: Number(p.owner_id), projectId };

  await query("UPDATE projects SET status = 'commenting', updated_at = now() WHERE id = $1", [projectId]);
  try {
    const [model, concurrency] = await Promise.all([
      getValidatedSetting('geminiModel'),
      getValidatedSetting('clipConcurrency'),
    ]);
    const prompt = await getPrompt('comment');
    const pool = (deps.getPool ?? getPool)();
    const clipper = deps.withClip ?? withClip;
    // When a withClip override is injected (e.g. in tests), clipsDir is never actually used by that
    // override, so we avoid calling projectDir() which requires runtime config.
    const resolvedClipsDir = deps.withClip ? '' : projectDir(projectId);
    const run = pLimit(concurrency);
    let completed = 0;
    const total = targets.length;

    // Snapshot for the Gemini calls; verified under lock before saving.
    const snap = await loadActive(query, projectId);
    if (structureSig(snap) !== structure) throw new Error('segments changed during comment');

    // Cut each target segment into its own clip and comment it in parallel.
    type SegResult = { seg: SegmentRow; options: CommentOption[]; retried: boolean; partial: boolean } | { seg: SegmentRow; failed: true };
    const segResults: SegResult[] = await Promise.all(
      targets.map((seg) =>
        run(async () => {
          const snapSeg = snap.find((s) => s.id === seg.id)!;
          let result: SegResult;
          try {
            const r = await clipper(
              p.proxy_path!,
              resolvedClipsDir,
              seg.idx,
              snapSeg.startSec,
              snapSeg.endSec,
              (clipFile) => commentOneSegment(clipFile, snapSeg, k, model, prompt, pool, ctx),
            );
            result = { seg: snapSeg, ...r };
          } catch (e) {
            if (e instanceof CommentParseError) throw e;
            result = { seg: snapSeg, failed: true as const };
          }
          completed++;
          await deps.onProgress?.(Math.round((completed / total) * 95));
          return result;
        }),
      ),
    );

    // Accumulate retried count.
    for (const r of segResults) {
      if (!('failed' in r) && r.retried) result.retried++;
    }

    // Build answers map for the save step.
    const answers = new Map<number, CommentOption[]>();
    for (const r of segResults) {
      if (!('failed' in r)) answers.set(r.seg.idx, r.options);
    }

    const saved = await tx(async (q) => {
      await q('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
      const fresh = await loadActive(q, projectId);
      if (fullSig(fresh) !== fullSig(snap)) throw new Error('segments changed during comment');
      let generated = 0;
      let problems = 0;
      let failedSegments = 0;
      let partialSegments = 0;
      for (const r of segResults) {
        const s = r.seg;
        if ('failed' in r) {
          failedSegments++;
          continue;
        }
        const kept = await q<OptRow>(
          `SELECT segment_id, option_no, selected, edited, reasoning, anchor_vi, anchor_es, anchor_pt, text_vi, text_es, text_pt
           FROM comment_options WHERE segment_id = $1 AND edited ORDER BY option_no`,
          [s.id],
        );
        const need = k - kept.length;
        if (need <= 0) continue;
        const freshOptions = (answers.get(s.idx) ?? []).slice(0, need);
        let partial = r.partial;
        if (freshOptions.length < need) {
          const [{ n }] = await q<{ n: number | string }>('SELECT count(*) AS n FROM comment_options WHERE segment_id = $1 AND edited = false', [s.id]);
          if (!freshOptions.length || Number(n) > 0) {
            failedSegments++;
            continue;
          }
          partial = true;
        }
        const checks = validateSegmentOptions([...kept.map(toOption), ...freshOptions]).slice(kept.length);
        if (partial) for (const c of checks) c.problems.push('too_few_options');
        await q('DELETE FROM comment_options WHERE segment_id = $1 AND edited = false', [s.id]);
        let no = kept.reduce((m, o) => Math.max(m, Number(o.option_no)), 0);
        for (let i = 0; i < freshOptions.length; i++) {
          const o = freshOptions[i];
          await q(
            `INSERT INTO comment_options (segment_id, option_no, reasoning, selected, anchor_vi, anchor_es, anchor_pt, text_vi, text_es, text_pt, edited, problems)
             VALUES ($1, $2, $3, false, $4, $5, $6, $7, $8, $9, false, $10)`,
            [s.id, ++no, o.reasoning, o.anchors.vi, o.anchors.es, o.anchors.pt, o.text.vi, o.text.es, o.text.pt, checks[i].problems],
          );
          if (checks[i].problems.length) problems++;
        }
        if (partial) {
          partialSegments++;
        } else {
          await q('UPDATE segments SET comments_stale = false WHERE id = $1', [s.id]);
          generated++;
        }
      }
      return { generated, problems, failedSegments, partialSegments };
    });

    result.generated += saved.generated;
    result.problems += saved.problems;
    result.failedSegments += saved.failedSegments;
    result.partialSegments += saved.partialSegments;

    const next = COMMENTED_FROM.includes(p.status) ? 'commented' : p.status;
    await query("UPDATE projects SET status = $2, updated_at = now() WHERE id = $1 AND status = 'commenting'", [projectId, next]);
    return result;
  } catch (e) {
    await query("UPDATE projects SET status = $2, updated_at = now() WHERE id = $1 AND status = 'commenting'", [
      projectId,
      p.status === 'commenting' ? 'described' : p.status,
    ]);
    throw e;
  }
}

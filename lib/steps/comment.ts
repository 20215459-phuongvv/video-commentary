import { query, tx, type Query } from '@/db/client';
import { formatRange } from '@/lib/format/time';
import { getPool, type GeminiPool, type Part } from '@/lib/gemini/pool';
import { getPrompt } from '@/lib/prompts/templates';
import { loadSegments, type SegmentRow } from '@/lib/segments/apply';
import { getValidatedSetting } from '@/lib/settings';
import { COMMENT_SCHEMA, commentResponseSchema, type CommentOption } from './commentSchema';
import { validateSegmentOptions } from './validateComment';

export class CommentParseError extends Error {
  name = 'CommentParseError';
}

export const BATCH_SIZE = 5;
export const CONTEXT_WINDOW = 5;
export const NEIGHBOURS = 2;
export const OPTION_COUNT_MIN = 3;
export const OPTION_COUNT_MAX = 5;

export const SITUATIONS_HEADER = 'Danh sách tình huống (số thứ tự: mô tả (mm:ss–mm:ss)):';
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

export function situationsText(segs: SegmentRow[]): string {
  return [SITUATIONS_HEADER, ...segs.map((s) => `${s.idx}: ${oneLine(s.description)} (${formatRange(s.startSec, s.endSec)})`)].join('\n');
}

/** Context lines for segments that have options: the selected option, else the first. Null when there is nothing to show. */
function contextText(segs: SegmentRow[], options: Map<number, OptRow[]>): string | null {
  const lines: string[] = [];
  for (const s of segs) {
    const list = options.get(s.id);
    if (!list?.length) continue;
    const o = toOption(list.find((x) => x.selected) ?? list[0]);
    lines.push(
      `${s.idx}: tư duy: ${oneLine(o.reasoning)} | điểm neo: ${oneLine(o.anchors.vi)}`,
      `  vi: ${oneLine(o.text.vi)}`,
      `  es: ${oneLine(o.text.es)}`,
      `  pt: ${oneLine(o.text.pt)}`,
    );
  }
  return lines.length ? [CONTEXT_HEADER, ...lines].join('\n') : null;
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

/** Problems that make a segment's answer worth one retry; empty when it passes. */
function segmentIssues(options: CommentOption[], k: number): string[] {
  const issues: string[] = [];
  if (options.length !== k) issues.push(`expected ${k} options, got ${options.length}`);
  validateSegmentOptions(options).forEach((v, i) => {
    if (!v.ok) issues.push(`option ${i + 1}: ${v.problems.join(', ')}`);
  });
  return issues;
}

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
export type CommentDeps = { getPool?: () => Pick<GeminiPool, 'generate'>; onProgress?: (pct: number) => Promise<void> };

const COMMENTED_FROM = ['described', 'commented', 'commenting'];

export async function runComment(projectId: number, opts: CommentOpts = {}, deps: CommentDeps = {}): Promise<CommentResult> {
  const [p] = await query<{ owner_id: number | string; proxy_path: string | null; status: string }>(
    'SELECT owner_id, proxy_path, status FROM projects WHERE id = $1',
    [projectId],
  );
  if (!p) throw new Error('project not found');
  if (!p.proxy_path) throw new Error('project has no proxy video yet');
  const k = await getOptionCount();
  const segs = await loadSegments(query, projectId);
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

  const batches: number[][] = [];
  for (let i = 0; i < targets.length; i += BATCH_SIZE) batches.push(targets.slice(i, i + BATCH_SIZE).map((s) => s.id));
  const structure = structureSig(segs);
  const ctx = { userId: Number(p.owner_id), projectId };

  await query("UPDATE projects SET status = 'commenting', updated_at = now() WHERE id = $1", [projectId]);
  try {
    const model = await getValidatedSetting('geminiModel');
    const prompt = await getPrompt('comment');
    const pool = (deps.getPool ?? getPool)();
    for (let b = 0; b < batches.length; b++) {
      // Snapshot used for this batch's request; re-checked under lock before saving (the call can take minutes).
      const snap = await loadSegments(query, projectId);
      if (structureSig(snap) !== structure) throw new Error('segments changed during comment');
      const opts0 = await loadOptions(query, projectId);
      const batch = batches[b].map((id) => snap.find((s) => s.id === id)!);
      const ctxSegs =
        only !== undefined
          ? snap.filter((s) => s.idx !== only && Math.abs(s.idx - only) <= NEIGHBOURS)
          : snap.filter((s) => s.idx < batch[0].idx && opts0.get(s.id)?.length).slice(-CONTEXT_WINDOW);
      const context = contextText(ctxSegs, opts0);

      const ask = async (list: SegmentRow[], problems?: Map<number, string[]>) => {
        const parts: Part[] = [{ localPath: p.proxy_path! }, { text: prompt }, { text: situationsText(list) }];
        if (context) parts.push({ text: context });
        parts.push({ text: instructionText(k, problems) });
        const res = await pool.generate({ model, parts, responseSchema: COMMENT_SCHEMA }, ctx);
        return parseCommentResponse(res.text, list.map((s) => s.idx));
      };

      const answers = await ask(batch);
      const failed = new Map<number, string[]>();
      for (const s of batch) {
        const issues = segmentIssues(answers.get(s.idx)!, k);
        if (issues.length) failed.set(s.idx, issues);
      }
      if (failed.size) {
        // Exactly one retry for the failing segments; whatever comes back is stored, with problems flagged.
        result.retried += failed.size;
        const again = await ask(batch.filter((s) => failed.has(s.idx)), failed);
        // Keep the better answer per segment: the retry only when it has at least as many options as the first.
        for (const [idx, o] of again) if (o.length >= answers.get(idx)!.length) answers.set(idx, o);
      }

      const saved = await tx(async (q) => {
        // Same lock segment edits take; then verify the segments are still what Gemini saw.
        await q('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
        const fresh = await loadSegments(q, projectId);
        if (fullSig(fresh) !== fullSig(snap)) throw new Error('segments changed during comment');
        let generated = 0;
        let problems = 0;
        let failedSegments = 0;
        let partialSegments = 0;
        for (const s of batch) {
          const kept = await q<OptRow>(
            `SELECT segment_id, option_no, selected, edited, reasoning, anchor_vi, anchor_es, anchor_pt, text_vi, text_es, text_pt
             FROM comment_options WHERE segment_id = $1 AND edited ORDER BY option_no`,
            [s.id],
          );
          const need = k - kept.length;
          if (need <= 0) continue;
          const fresh = answers.get(s.idx)!.slice(0, need);
          let partial = false;
          if (fresh.length < need) {
            const [{ n }] = await q<{ n: number | string }>('SELECT count(*) AS n FROM comment_options WHERE segment_id = $1 AND edited = false', [s.id]);
            if (!fresh.length || Number(n) > 0) {
              // Nothing usable, or old options exist: keep the old ones and leave the flags as they are.
              failedSegments++;
              continue;
            }
            // First generation: a short answer beats nothing; flag it and keep the segment marked outdated.
            partial = true;
          }
          // Duplicate anchors are checked against the kept (edited) options too.
          const checks = validateSegmentOptions([...kept.map(toOption), ...fresh]).slice(kept.length);
          if (partial) for (const c of checks) c.problems.push('too_few_options');
          await q('DELETE FROM comment_options WHERE segment_id = $1 AND edited = false', [s.id]);
          let no = kept.reduce((m, o) => Math.max(m, Number(o.option_no)), 0);
          for (let i = 0; i < fresh.length; i++) {
            const o = fresh[i];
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
      await deps.onProgress?.(Math.round(((b + 1) / batches.length) * 100));
    }
    // Only a project at the describe/comment stage advances; anything else keeps its status.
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

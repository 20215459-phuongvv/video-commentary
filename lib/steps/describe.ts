import { query, tx } from '@/db/client';
import { formatRange } from '@/lib/format/time';
import { getPool, type GeminiPool } from '@/lib/gemini/pool';
import { defaultPrompt, getPrompt } from '@/lib/prompts/templates';
import { loadSegments } from '@/lib/segments/apply';
import { getValidatedSetting } from '@/lib/settings';

export class DescribeParseError extends Error {
  name = 'DescribeParseError';
}

export const DESCRIBE_SCHEMA = {
  type: 'object',
  properties: {
    descriptions: {
      type: 'array',
      items: { type: 'object', properties: { idx: { type: 'integer' }, text: { type: 'string' } }, required: ['idx', 'text'] },
    },
  },
  required: ['descriptions'],
};

/** Replaces every `{N}`; the rest of the text (including any trailing newline) is left byte-identical. */
export function renderDescribePrompt(n: number, template: string = defaultPrompt('describe')): string {
  return template.split('{N}').join(String(n));
}

const stripEcho = (idx: number, t: string) => t.trim().replace(new RegExp(`^${idx}\\s*[.:]\\s+`), '').trim();

/** Returns the n descriptions in idx order (index 0 is segment 1). */
export function parseDescriptions(text: string, n: number): string[] {
  const fail = (why: string) =>
    new DescribeParseError(`Could not read ${n} descriptions (${why}). Gemini response: ${text.slice(0, 300)}`);
  let items: { idx: number; text: string }[] | null = null;
  try {
    const list = (JSON.parse(text) as { descriptions?: unknown } | null)?.descriptions;
    if (Array.isArray(list)) {
      items = list.map((it: { idx?: unknown; text?: unknown }) => ({
        idx: typeof it?.idx === 'number' ? it.idx : NaN,
        text: typeof it?.text === 'string' ? it.text : '',
      }));
    }
  } catch {
    // fall back to numbered lines below
  }
  if (!items) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const parsed = lines.map((l) => /^(\d+)\s*[.:]\s*(.+)$/.exec(l));
    if (parsed.length === n && parsed.every(Boolean)) items = parsed.map((m) => ({ idx: Number(m![1]), text: m![2] }));
    else throw fail('not valid JSON or numbered lines');
  }
  if (items.length !== n) throw fail(`got ${items.length} items`);
  const out: string[] = new Array(n);
  for (const it of items) {
    if (!Number.isInteger(it.idx) || it.idx < 1 || it.idx > n || out[it.idx - 1] !== undefined) throw fail(`idx ${it.idx} is invalid or repeated`);
    const t = stripEcho(it.idx, it.text);
    if (!t) throw fail(`item ${it.idx} is empty`);
    out[it.idx - 1] = t;
  }
  return out;
}

/** Number of sentences, counting runs of terminators (`.`, `!`, `?`, `…`, `。`) in the trimmed text. */
export function sentenceCount(t: string): number {
  return (t.trim().match(/[.!?…。]+/g) ?? []).length;
}

export function timingTable(segs: { idx: number; startSec: number; endSec: number }[]): string {
  return ['Thời gian các đoạn (mm:ss–mm:ss):', ...segs.map((s) => `Đoạn ${s.idx}: ${formatRange(s.startSec, s.endSec)}`)].join('\n');
}

export type DescribeResult = { saved: number; skipped: number; flagged: number[] };
export type DescribeOpts = { onlySegmentIdx?: number; overwriteEdited?: boolean };
export type DescribeDeps = { getPool?: () => Pick<GeminiPool, 'generate'> };

export async function runDescribe(projectId: number, opts: DescribeOpts = {}, deps: DescribeDeps = {}): Promise<DescribeResult> {
  const [p] = await query<{ owner_id: number | string; proxy_path: string | null; status: string }>(
    'SELECT owner_id, proxy_path, status FROM projects WHERE id = $1',
    [projectId],
  );
  if (!p) throw new Error('project not found');
  if (!p.proxy_path) throw new Error('project has no proxy video yet');
  const segs = await loadSegments(query, projectId);
  if (!segs.length) throw new Error('project has no segments');
  if (opts.onlySegmentIdx !== undefined && !segs.some((s) => s.idx === opts.onlySegmentIdx)) throw new Error(`segment ${opts.onlySegmentIdx} not found`);

  // Snapshot used for the Gemini request; re-checked under lock before saving (the call can take minutes).
  const snapshot = segs;
  const sig = (l: { id: number; idx: number; startSec: number; endSec: number }[]) =>
    l.map((s) => `${s.id}:${s.idx}:${Math.round(s.startSec * 1000)}:${Math.round(s.endSec * 1000)}`).join('|');
  const wanted = (l: typeof segs) => (opts.onlySegmentIdx === undefined ? l : l.filter((s) => s.idx === opts.onlySegmentIdx));
  const initial = wanted(segs).filter((s) => opts.overwriteEdited || !s.descriptionEdited);
  if (!initial.length) return { saved: 0, skipped: wanted(segs).length, flagged: [] };

  await query("UPDATE projects SET status = 'describing', updated_at = now() WHERE id = $1", [projectId]);
  try {
    const model = await getValidatedSetting('geminiModel');
    const prompt = renderDescribePrompt(snapshot.length, await getPrompt('describe'));
    // Even for a single-segment request the whole video and whole timing table are sent and all n descriptions are
    // requested (the numbering prompt only makes sense for the full video); only the targeted rows are saved.
    const res = await (deps.getPool ?? getPool)().generate(
      {
        model,
        parts: [{ localPath: p.proxy_path }, { text: prompt }, { text: timingTable(snapshot) }],
        responseSchema: DESCRIBE_SCHEMA,
      },
      { userId: Number(p.owner_id), projectId },
    );
    const texts = parseDescriptions(res.text, snapshot.length);
    const overwrite = !!opts.overwriteEdited;
    const out = await tx(async (q) => {
      // Same lock segment edits take; then verify the segments are still what Gemini described.
      await q('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
      const fresh = await loadSegments(q, projectId);
      if (sig(fresh) !== sig(snapshot)) throw new Error('segments changed during describe');
      const targets = wanted(fresh).filter((s) => overwrite || !s.descriptionEdited);
      let saved = 0;
      const savedIdx: number[] = [];
      for (const s of targets) {
        const r = await q<{ id: number }>(
          `UPDATE segments SET description = $2, description_edited = false, stale = false,
             comments_stale = comments_stale OR description IS DISTINCT FROM $2
           WHERE id = $1 AND (description_edited = false OR $3) RETURNING id`,
          [s.id, texts[s.idx - 1], overwrite],
        );
        if (r.length) {
          saved++;
          savedIdx.push(s.idx);
        }
      }
      // Only advance a project that is still at the describe stage; later stages keep their status.
      const next = p.status === 'ready_for_edit' || p.status === 'described' || p.status === 'describing' ? 'described' : p.status;
      await q("UPDATE projects SET status = $2, updated_at = now() WHERE id = $1 AND status = 'describing'", [projectId, next]);
      return { saved, skipped: wanted(fresh).length - saved, savedIdx };
    });
    const flagged = out.savedIdx.filter((i) => sentenceCount(texts[i - 1]) > 2);
    return { saved: out.saved, skipped: out.skipped, flagged };
  } catch (e) {
    await query("UPDATE projects SET status = $2, updated_at = now() WHERE id = $1 AND status = 'describing'", [projectId, p.status === 'describing' ? 'ready_for_edit' : p.status]);
    throw e;
  }
}

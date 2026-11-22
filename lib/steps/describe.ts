import { query, tx } from '@/db/client';
import { getPool, type GeminiPool } from '@/lib/gemini/pool';
import { defaultPrompt, getPrompt } from '@/lib/prompts/templates';
import { loadSegments, type SegmentRow } from '@/lib/segments/apply';
import { getValidatedSetting } from '@/lib/settings';
import { pLimit } from '@/lib/concurrency';
import { withClip } from '@/lib/ffmpeg/clip';
import { projectDir } from '@/lib/storage';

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

/** Parses a single-segment describe response (expects exactly 1 item with the given idx). */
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

/** Parses a single-segment describe response (1 item; idx in the response is ignored — the clip IS the segment). */
function parseSingleDescription(text: string, segIdx: number): string {
  const fail = (why: string) =>
    new DescribeParseError(`Could not read description for segment ${segIdx} (${why}). Gemini response: ${text.slice(0, 300)}`);
  let items: { text: string }[] | null = null;
  try {
    const list = (JSON.parse(text) as { descriptions?: unknown } | null)?.descriptions;
    if (Array.isArray(list)) {
      items = list.map((it: { text?: unknown }) => ({
        text: typeof it?.text === 'string' ? it.text : '',
      }));
    }
  } catch {
    // fall back to numbered lines
  }
  if (!items) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const parsed = lines.map((l) => /^(\d+)\s*[.:]\s*(.+)$/.exec(l));
    if (parsed.length === 1 && parsed[0]) items = [{ text: parsed[0][2] }];
    else throw fail('not valid JSON or numbered lines');
  }
  if (items.length === 0) throw fail('no items in response');
  // If Gemini returns multiple items despite the single-clip prompt, take the first one.
  const t = stripEcho(segIdx, items[0].text);
  if (!t) throw fail('item is empty');
  return t;
}

/** Number of sentences, counting runs of terminators (`.`, `!`, `?`, `…`, `。`) in the trimmed text. */
export function sentenceCount(t: string): number {
  return (t.trim().match(/[.!?…。]+/g) ?? []).length;
}

/** Patterns indicating a generic/vague description that doesn't describe the specific clip. */
const GENERIC_PATTERNS = [
  /video\s+(tổng\s+hợp|ghi\s+lại\s+nhiều|hài\s+hước)/i,
  /các\s+video/i,
  /nhiều\s+(người|tình\s+huống|khoảnh\s+khắc)/i,
  /tổng\s+hợp\s+(những|các)/i,
  /khoảnh\s+khắc\s+(hài\s+hước|bất\s+ngờ|tai\s+nạn)\s+(của\s+nhiều|trong\s+sinh)/i,
];

/** Returns true when the description looks generic rather than specific to this segment. */
export function isGenericDescription(t: string): boolean {
  return GENERIC_PATTERNS.some((re) => re.test(t));
}

export type DescribeResult = { saved: number; skipped: number; flagged: number[] };
export type DescribeOpts = { onlySegmentIdx?: number; overwriteEdited?: boolean };
export type DescribeDeps = {
  getPool?: () => Pick<GeminiPool, 'generate'>;
  onProgress?: (pct: number) => Promise<void>;
  withClip?: typeof import('@/lib/ffmpeg/clip').withClip;
};

/**
 * Prompt sent to Gemini for a single-segment clip.
 * Loaded from DB (admin-editable) or falls back to the file default.
 * Unlike the full-video prompt (which asks Gemini to number N segments), this simply
 * asks for a description of whatever is in the clip.
 */
export const SINGLE_SEGMENT_DESCRIBE_PROMPT =
  'Đoạn video này có thể bắt đầu bằng vài tích tắc cuối của đoạn trước — hãy BỎ QUA phần đó và chỉ mô tả nội dung từ khi số đếm mới xuất hiện trở đi.\n\n' +
  'Đoạn video thường ghép nhiều cảnh con liên tiếp. Hãy mô tả TẤT CẢ các cảnh theo thứ tự xuất hiện — đừng bỏ sót cảnh nào.\n\n' +
  'QUY TẮC:\n' +
  '- Nêu rõ NHÂN VẬT CỤ THỂ (ví dụ: một người đàn ông, một cô gái, một đứa trẻ) và HÀNH ĐỘNG CỤ THỂ của từng cảnh.\n' +
  '- Mỗi cảnh con viết thành 1 câu riêng, nối nhau bằng dấu chấm phẩy hoặc xuống dòng.\n' +
  '- Tổng độ dài: đủ để phân biệt đoạn này với bất kỳ đoạn nào khác, tối đa 5 câu.\n' +
  'TUYỆT ĐỐI KHÔNG dùng các câu chung chung như "video tổng hợp các tình huống hài hước", ' +
  '"nhiều người gặp tai nạn", "những khoảnh khắc bất ngờ" hay bất kỳ câu nào có thể áp dụng cho nhiều đoạn khác nhau.\n\n' +
  'Trả lời theo định dạng JSON: {"descriptions":[{"idx":1,"text":"<mô tả cụ thể>"}]}';

/** Calls Gemini for one segment clip and returns the description text. */
async function describeOneSegment(
  clipFile: string,
  seg: SegmentRow,
  model: string,
  prompt: string,
  pool: Pick<GeminiPool, 'generate'>,
  ctx: { userId: number; projectId: number },
): Promise<string> {
  const res = await pool.generate(
    {
      model,
      parts: [{ localPath: clipFile }, { text: prompt }],
      responseSchema: DESCRIBE_SCHEMA,
    },
    ctx,
  );
  return parseSingleDescription(res.text, seg.idx);
}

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

  const snapshot = segs;
  const sig = (l: { id: number; idx: number; startSec: number; endSec: number }[]) =>
    l.map((s) => `${s.id}:${s.idx}:${Math.round(s.startSec * 1000)}:${Math.round(s.endSec * 1000)}`).join('|');
  // Excluded segments (intro, outro...) are never described.
  const wanted = (l: typeof segs) => l.filter((s) => !s.excluded && (opts.onlySegmentIdx === undefined || s.idx === opts.onlySegmentIdx));
  const targets = wanted(segs).filter((s) => opts.overwriteEdited || !s.descriptionEdited);
  if (!targets.length) return { saved: 0, skipped: wanted(segs).length, flagged: [] };

  await query("UPDATE projects SET status = 'describing', updated_at = now() WHERE id = $1", [projectId]);
  try {
    const [model, concurrency, prompt] = await Promise.all([
      getValidatedSetting('geminiModel'),
      getValidatedSetting('clipConcurrency'),
      getPrompt('describe'),
    ]);
    const pool = (deps.getPool ?? getPool)();
    const ctx = { userId: Number(p.owner_id), projectId };
    const clipper = deps.withClip ?? withClip;
    // When a withClip override is injected (e.g. in tests), clipsDir is never actually used by that
    // override, so we avoid calling projectDir() which requires runtime config.
    const resolvedClipsDir = deps.withClip ? '' : projectDir(projectId);
    const run = pLimit(concurrency);
    let completed = 0;
    const total = targets.length;

    // Cut each target segment into its own clip and describe it in parallel (up to `concurrency` at once).
    const results = await Promise.all(
      targets.map((seg) =>
        run(async () => {
          const result = await clipper(p.proxy_path!, resolvedClipsDir, seg.idx, seg.startSec, seg.endSec, (clipFile) =>
            describeOneSegment(clipFile, seg, model, prompt, pool, ctx),
          );
          completed++;
          await deps.onProgress?.(Math.round((completed / total) * 95)); // reserve last 5% for DB save
          return result;
        }),
      ),
    );

    // Build idx -> description text map.
    const textMap = new Map<number, string>();
    for (let i = 0; i < targets.length; i++) textMap.set(targets[i].idx, results[i]);

    const overwrite = !!opts.overwriteEdited;
    const out = await tx(async (q) => {
      await q('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
      const fresh = await loadSegments(q, projectId);
      if (sig(fresh) !== sig(snapshot)) throw new Error('segments changed during describe');
      const saveTargets = wanted(fresh).filter((s) => overwrite || !s.descriptionEdited);
      let saved = 0;
      const savedIdx: number[] = [];
      for (const s of saveTargets) {
        const text = textMap.get(s.idx);
        if (text === undefined) continue; // segment had no description computed (edited/skipped)
        const r = await q<{ id: number }>(
          `UPDATE segments SET description = $2, description_edited = false, stale = false,
             comments_stale = comments_stale OR description IS DISTINCT FROM $2
           WHERE id = $1 AND (description_edited = false OR $3) RETURNING id`,
          [s.id, text, overwrite],
        );
        if (r.length) {
          saved++;
          savedIdx.push(s.idx);
        }
      }
      const next = p.status === 'ready_for_edit' || p.status === 'described' || p.status === 'describing' ? 'described' : p.status;
      await q("UPDATE projects SET status = $2, updated_at = now() WHERE id = $1 AND status = 'describing'", [projectId, next]);
      return { saved, skipped: wanted(fresh).length - saved, savedIdx };
    });
    const flagged = out.savedIdx.filter((idx) => {
      const t = textMap.get(idx);
      return t !== undefined && (sentenceCount(t) > 2 || isGenericDescription(t));
    });
    return { saved: out.saved, skipped: out.skipped, flagged };
  } catch (e) {
    await query("UPDATE projects SET status = $2, updated_at = now() WHERE id = $1 AND status = 'describing'", [
      projectId,
      p.status === 'describing' ? 'ready_for_edit' : p.status,
    ]);
    throw e;
  }
}

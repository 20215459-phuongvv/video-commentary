import { z } from 'zod';
import { tx, type Query } from '@/db/client';
import { logActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth/provider';
import { errorResponse, HttpError, readJson } from '@/lib/http';
import { LANGS } from '@/lib/steps/commentSchema';
import { validateSegmentOptions } from '@/lib/steps/validateComment';
import { assertOwnerOrAdmin, parseProjectId } from '@/lib/storage';

export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string; optionId: string } };
const field = z.string().trim().min(1).max(400);
const perLang = z.object({ vi: field.optional(), es: field.optional(), pt: field.optional() }).strict().refine((o) => Object.keys(o).length > 0);
const Body = z
  .object({ select: z.literal(true).optional(), texts: perLang.optional(), anchors: perLang.optional() })
  .strict()
  .refine((b) => b.select !== undefined || b.texts !== undefined || b.anchors !== undefined);

type OptRow = {
  id: number | string;
  option_no: number;
  reasoning: string | null;
  selected: boolean;
  edited: boolean;
  anchor_vi: string | null;
  anchor_es: string | null;
  anchor_pt: string | null;
  text_vi: string | null;
  text_es: string | null;
  text_pt: string | null;
  problems: string[] | null;
};
const COLS = 'id, option_no, reasoning, selected, edited, anchor_vi, anchor_es, anchor_pt, text_vi, text_es, text_pt, problems';
const notFound = () => new HttpError(404, 'Comment option not found', 'OPTION_NOT_FOUND');
/** Segment-level fact set at generation time; not derivable from the text, so it survives edits. */
const KEEP = 'too_few_options';

const loadOpts = (q: Query, segmentId: number) => q<OptRow>(`SELECT ${COLS} FROM comment_options WHERE segment_id = $1 ORDER BY option_no`, [segmentId]);
const view = (o: OptRow) => ({
  id: Number(o.id),
  optionNo: Number(o.option_no),
  reasoning: o.reasoning ?? '',
  selected: o.selected,
  edited: o.edited,
  anchors: { vi: o.anchor_vi ?? '', es: o.anchor_es ?? '', pt: o.anchor_pt ?? '' },
  texts: { vi: o.text_vi ?? '', es: o.text_es ?? '', pt: o.text_pt ?? '' },
  problems: o.problems ?? [],
});

/**
 * Selects and/or edits one comment option. `select` makes it the only selected option of its segment;
 * `texts`/`anchors` overwrite those fields, mark it edited and re-validate every option of the segment
 * so stored problems always match stored text. Returns the segment with its options (GET shape).
 */
export async function PUT(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    await assertOwnerOrAdmin(user, id);
    if (!/^\d{1,15}$/.test(params.optionId)) throw notFound();
    const optionId = Number(params.optionId);
    const raw = await readJson(req);
    const parsed = Body.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, 'Invalid request body');
    const { select, texts, anchors } = parsed.data;

    const out = await tx(async (q) => {
      // Same project row lock as segment edits and the comment job's save.
      const proj = await q<{ status: string }>('SELECT id, status FROM projects WHERE id = $1 FOR UPDATE', [id]);
      if (!proj.length) throw new HttpError(404, 'Project not found');
      if (proj[0].status === 'commenting') throw new HttpError(409, 'Comment options are being generated, try again later', 'COMMENTING');
      const [target] = await q<{ segment_id: number | string; option_no: number; idx: number; start_sec: number | string; end_sec: number | string; description: string | null; stale: boolean; comments_stale: boolean }>(
        `SELECT o.segment_id, o.option_no, s.idx, s.start_sec, s.end_sec, s.description, s.stale, s.comments_stale
         FROM comment_options o JOIN segments s ON s.id = o.segment_id WHERE o.id = $1 AND s.project_id = $2`,
        [optionId, id],
      );
      if (!target) throw notFound();
      const segmentId = Number(target.segment_id);

      if (select) {
        await q('UPDATE comment_options SET selected = (id = $2) WHERE segment_id = $1 AND selected <> (id = $2)', [segmentId, optionId]);
      }
      if (texts || anchors) {
        const sets: string[] = [];
        const vals: unknown[] = [optionId];
        for (const l of LANGS) {
          if (texts?.[l] !== undefined) sets.push(`text_${l} = $${vals.push(texts[l])}`);
          if (anchors?.[l] !== undefined) sets.push(`anchor_${l} = $${vals.push(anchors[l])}`);
        }
        await q(`UPDATE comment_options SET ${sets.join(', ')}, edited = true WHERE id = $1`, vals);
        // Re-validate the whole segment: an anchor change can add or clear duplicate_anchor on siblings.
        const all = await loadOpts(q, segmentId);
        const checks = validateSegmentOptions(all.map((o) => { const v = view(o); return { anchors: v.anchors, text: v.texts }; }));
        for (let i = 0; i < all.length; i++) {
          const next: string[] = [...checks[i].problems, ...(all[i].problems ?? []).filter((p) => p === KEEP)];
          const prev = all[i].problems ?? [];
          if (next.length !== prev.length || next.some((p, j) => p !== prev[j])) {
            await q('UPDATE comment_options SET problems = $2 WHERE id = $1', [all[i].id, next]);
          }
        }
      }
      return {
        idx: Number(target.idx),
        optionNo: Number(target.option_no),
        segment: {
          segmentId,
          idx: Number(target.idx),
          startSec: Number(target.start_sec),
          endSec: Number(target.end_sec),
          description: target.description ?? '',
          stale: target.stale,
          commentsStale: target.comments_stale,
          options: (await loadOpts(q, segmentId)).map(view),
        },
      };
    });
    const detail = { idx: out.idx, optionNo: out.optionNo };
    if (select) await logActivity(user, 'options.select', String(id), detail);
    if (texts || anchors) await logActivity(user, 'options.edit', String(id), detail);
    return Response.json({ segment: out.segment });
  } catch (e) {
    return errorResponse(e);
  }
}

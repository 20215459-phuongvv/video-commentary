import { query } from '@/db/client';
import { requireUser } from '@/lib/auth/provider';
import { errorResponse } from '@/lib/http';
import { loadSegments } from '@/lib/segments/apply';
import { assertOwnerOrAdmin, parseProjectId } from '@/lib/storage';

export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };
type OptRow = {
  id: number | string;
  segment_id: number | string;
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

/** Every segment (idx order) with its comment options (option_no order). */
export async function GET(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    await assertOwnerOrAdmin(user, id);
    const segs = (await loadSegments(query, id)).filter((s) => !s.excluded);
    const flags = await query<{ id: number | string; comments_stale: boolean }>('SELECT id, comments_stale FROM segments WHERE project_id = $1', [id]);
    const commentsStale = new Map(flags.map((f) => [Number(f.id), f.comments_stale]));
    const rows = await query<OptRow>(
      `SELECT o.id, o.segment_id, o.option_no, o.reasoning, o.selected, o.edited, o.anchor_vi, o.anchor_es, o.anchor_pt, o.text_vi, o.text_es, o.text_pt, o.problems
       FROM comment_options o JOIN segments s ON s.id = o.segment_id WHERE s.project_id = $1 ORDER BY s.idx, o.option_no`,
      [id],
    );
    const bySeg = new Map<number, OptRow[]>();
    for (const r of rows) bySeg.set(Number(r.segment_id), [...(bySeg.get(Number(r.segment_id)) ?? []), r]);
    return Response.json({
      segments: segs.map((s) => ({
        segmentId: s.id,
        idx: s.idx,
        label: s.label,
        startSec: s.startSec,
        endSec: s.endSec,
        description: s.description,
        stale: s.stale,
        commentsStale: commentsStale.get(s.id) ?? false,
        options: (bySeg.get(s.id) ?? []).map((o) => ({
          id: Number(o.id),
          optionNo: Number(o.option_no),
          reasoning: o.reasoning ?? '',
          selected: o.selected,
          edited: o.edited,
          anchors: { vi: o.anchor_vi ?? '', es: o.anchor_es ?? '', pt: o.anchor_pt ?? '' },
          texts: { vi: o.text_vi ?? '', es: o.text_es ?? '', pt: o.text_pt ?? '' },
          problems: o.problems ?? [],
        })),
      })),
    });
  } catch (e) {
    return errorResponse(e);
  }
}

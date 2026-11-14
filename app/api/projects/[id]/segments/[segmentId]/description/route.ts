import { z } from 'zod';
import { tx } from '@/db/client';
import { logActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth/provider';
import { errorResponse, HttpError, readJson } from '@/lib/http';
import { assertOwnerOrAdmin, parseProjectId } from '@/lib/storage';

export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string; segmentId: string } };
const Body = z.object({
  description: z.string().trim().max(2000),
  expect: z.object({ startSec: z.number().finite(), endSec: z.number().finite() }).optional(),
});
const TOL = 0.0005;

export async function PUT(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    await assertOwnerOrAdmin(user, id);
    if (!/^\d{1,15}$/.test(params.segmentId)) throw new HttpError(404, 'Segment not found');
    const segmentId = Number(params.segmentId);
    const raw = await readJson(req);
    const parsed = Body.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, 'Invalid request body');
    const { description, expect } = parsed.data;
    // Take the same project row lock as applySegmentOp, then check and write under it.
    const r = await tx(async (q) => {
      const proj = await q<{ status: string }>('SELECT status FROM projects WHERE id = $1 FOR UPDATE', [id]);
      if (!proj.length) throw new HttpError(404, 'Project not found');
      if (proj[0].status === 'describing') throw new HttpError(409, 'Descriptions are being generated, try again later', 'DESCRIBING');
      const cur = await q<{ start_sec: number | string; end_sec: number | string }>('SELECT start_sec, end_sec FROM segments WHERE id = $1 AND project_id = $2', [segmentId, id]);
      if (!cur.length) throw new HttpError(404, 'Segment not found');
      if (expect && (Math.abs(Number(cur[0].start_sec) - expect.startSec) > TOL || Math.abs(Number(cur[0].end_sec) - expect.endSec) > TOL)) {
        throw new HttpError(409, 'Segments changed, reload', 'STALE');
      }
      const rows = await q<{ id: number | string; idx: number; start_sec: number | string; end_sec: number | string; description: string; description_edited: boolean; stale: boolean }>(
        `UPDATE segments SET description = $2, description_edited = true, stale = false,
           comments_stale = comments_stale OR description IS DISTINCT FROM $2 WHERE id = $1
         RETURNING id, idx, start_sec, end_sec, description, description_edited, stale`,
        [segmentId, description],
      );
      return rows[0];
    });
    await logActivity(user, 'segments.edit_description', String(id), { idx: Number(r.idx) });
    return Response.json({
      segment: { id: Number(r.id), idx: Number(r.idx), startSec: Number(r.start_sec), endSec: Number(r.end_sec), description: r.description, descriptionEdited: r.description_edited, stale: r.stale },
    });
  } catch (e) {
    return errorResponse(e);
  }
}

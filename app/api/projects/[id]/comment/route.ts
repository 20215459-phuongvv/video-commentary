import { z } from 'zod';
import { query } from '@/db/client';
import { logActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth/provider';
import { errorResponse, HttpError, readJson } from '@/lib/http';
import { enqueue, JobAlreadyActiveError } from '@/lib/jobs/queue';
import { assertOwnerOrAdmin, parseProjectId } from '@/lib/storage';

export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };
const Body = z.object({ onlySegmentIdx: z.number().int().min(1).optional(), force: z.boolean().optional() });

export async function POST(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    const project = await assertOwnerOrAdmin(user, id);
    const raw = await readJson(req, { allowEmpty: true });
    const parsed = Body.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, 'Invalid request body');
    const segs = await query<{ idx: number; described: boolean }>(
      "SELECT idx, coalesce(btrim(description), '') <> '' AS described FROM segments WHERE project_id = $1 AND NOT excluded",
      [id],
    );
    if (!segs.length) throw new HttpError(409, 'Project has no segments', 'NO_SEGMENTS');
    const [proj] = await query<{ proxy_path: string | null }>('SELECT proxy_path FROM projects WHERE id = $1', [id]);
    if (!proj.proxy_path) throw new HttpError(409, 'Project has no proxy video yet', 'NO_PROXY');
    if (project.status === 'describing') throw new HttpError(409, 'Project is being described', 'DESCRIBING');
    const only = parsed.data.onlySegmentIdx;
    if (only !== undefined && !segs.some((s) => Number(s.idx) === only)) throw new HttpError(404, 'Segment not found');
    if (!segs.some((s) => s.described)) throw new HttpError(409, 'No segment has a description yet', 'NO_DESCRIPTIONS');
    const [{ busy }] = await query<{ busy: number | string }>(
      "SELECT count(*) AS busy FROM jobs WHERE project_id = $1 AND type = 'comment' AND status IN ('queued', 'running')",
      [id],
    );
    if (Number(busy) > 0) throw new HttpError(409, 'A comment job is already queued or running', 'JOB_ACTIVE');
    let jobId: number;
    try {
      jobId = await enqueue('comment', id, parsed.data);
    } catch (e) {
      if (e instanceof JobAlreadyActiveError) throw new HttpError(409, 'A comment job is already queued or running', 'JOB_ACTIVE');
      throw e;
    }
    await logActivity(user, 'project.comment_requested', String(id), { jobId, ...parsed.data });
    return Response.json({ jobId });
  } catch (e) {
    return errorResponse(e);
  }
}

import { z } from 'zod';
import { query } from '@/db/client';
import { logActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth/provider';
import { errorResponse, HttpError, readJson } from '@/lib/http';
import { enqueue, JobAlreadyActiveError } from '@/lib/jobs/queue';
import { assertOwnerOrAdmin, parseProjectId } from '@/lib/storage';

export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };
const Body = z.object({ onlySegmentIdx: z.number().int().min(1).optional(), overwriteEdited: z.boolean().optional() });

export async function POST(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    await assertOwnerOrAdmin(user, id);
    const raw = await readJson(req, { allowEmpty: true });
    const parsed = Body.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, 'Invalid request body');
    const [{ n }] = await query<{ n: number | string }>('SELECT count(*) AS n FROM segments WHERE project_id = $1', [id]);
    if (Number(n) === 0) throw new HttpError(409, 'Project has no segments', 'NO_SEGMENTS');
    const [proj] = await query<{ proxy_path: string | null }>('SELECT proxy_path FROM projects WHERE id = $1', [id]);
    if (!proj.proxy_path) throw new HttpError(409, 'Project has no proxy video yet', 'NO_PROXY');
    const [{ busy }] = await query<{ busy: number | string }>(
      "SELECT count(*) AS busy FROM jobs WHERE project_id = $1 AND type = 'describe' AND status IN ('queued', 'running')",
      [id],
    );
    if (Number(busy) > 0) throw new HttpError(409, 'A describe job is already queued or running', 'JOB_ACTIVE');
    let jobId: number;
    try {
      jobId = await enqueue('describe', id, parsed.data);
    } catch (e) {
      if (e instanceof JobAlreadyActiveError) throw new HttpError(409, 'A describe job is already queued or running', 'JOB_ACTIVE');
      throw e;
    }
    await logActivity(user, 'project.describe_requested', String(id), { jobId, ...parsed.data });
    return Response.json({ jobId });
  } catch (e) {
    return errorResponse(e);
  }
}

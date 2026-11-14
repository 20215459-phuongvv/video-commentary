import { query } from '@/db/client';
import { logActivity } from '@/lib/activity';
import { requireUser } from '@/lib/auth/provider';
import { errorResponse, HttpError, readJson } from '@/lib/http';
import { enqueue, JobAlreadyActiveError } from '@/lib/jobs/queue';
import { assertOwnerOrAdmin, parseProjectId } from '@/lib/storage';

export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

export async function POST(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    const project = await assertOwnerOrAdmin(user, id);
    await readJson(req, { allowEmpty: true }); // CSRF: JSON content type + same origin; no body fields
    if (project.mode !== 'raw') throw new HttpError(409, 'Numbers are only burned in for raw-mode projects', 'NOT_RAW');
    const [{ n }] = await query<{ n: number | string }>('SELECT count(*) AS n FROM segments WHERE project_id = $1', [id]);
    if (Number(n) === 0) throw new HttpError(409, 'Project has no segments', 'NO_SEGMENTS');
    const [{ busy }] = await query<{ busy: number | string }>(
      "SELECT count(*) AS busy FROM jobs WHERE project_id = $1 AND type = 'burn_in' AND status IN ('queued', 'running')",
      [id],
    );
    if (Number(busy) > 0) throw new HttpError(409, 'A render is already queued or running', 'JOB_ACTIVE');
    let jobId: number;
    try {
      jobId = await enqueue('burn_in', id, {});
    } catch (e) {
      if (e instanceof JobAlreadyActiveError) throw new HttpError(409, 'A burn-in job is already queued or running', 'JOB_ACTIVE');
      throw e;
    }
    await logActivity(user, 'project.burn_in_requested', String(id), { jobId });
    return Response.json({ jobId });
  } catch (e) {
    return errorResponse(e);
  }
}

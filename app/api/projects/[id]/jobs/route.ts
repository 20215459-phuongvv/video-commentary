import { query } from '@/db/client';
import { errorResponse } from '@/lib/http';
import { requireUser } from '@/lib/auth/provider';
import { assertOwnerOrAdmin, parseProjectId } from '@/lib/storage';

export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

/** Latest job of each type for the project (error text only; no payload). */
export async function GET(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    await assertOwnerOrAdmin(user, id);
    const rows = await query<{ id: number | string; type: string; status: string; progress: number; error: string | null }>(
      `SELECT DISTINCT ON (type) id, type, status, progress, error FROM jobs WHERE project_id = $1 ORDER BY type, id DESC`,
      [id],
    );
    return Response.json({ jobs: rows.map((r) => ({ id: Number(r.id), type: r.type, status: r.status, progress: r.progress, error: r.error })) });
  } catch (e) {
    return errorResponse(e);
  }
}

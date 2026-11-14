import { query } from '@/db/client';
import { HttpError, errorResponse } from '@/lib/http';
import { requireUser } from '@/lib/auth/provider';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    const user = await requireUser(req);
    if (!/^\d{1,15}$/.test(params.id)) throw new HttpError(400, 'Invalid id');
    const rows = await query<{ status: string; progress: number; error: string | null; owner_id: number | string | null }>(
      `SELECT j.status, j.progress, j.error, p.owner_id FROM jobs j LEFT JOIN projects p ON p.id = j.project_id WHERE j.id = $1`,
      [Number(params.id)],
    );
    if (!rows.length) throw new HttpError(404, 'Job not found');
    const r = rows[0];
    if (user.role !== 'admin' && (r.owner_id == null || Number(r.owner_id) !== user.id)) throw new HttpError(403, 'Forbidden');
    return Response.json({ status: r.status, progress: r.progress, error: r.error });
  } catch (e) {
    return errorResponse(e);
  }
}

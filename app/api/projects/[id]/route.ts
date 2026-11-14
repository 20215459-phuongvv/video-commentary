import { query } from '@/db/client';
import { errorResponse } from '@/lib/http';
import { requireUser } from '@/lib/auth/provider';
import { assertOwnerOrAdmin, parseProjectId, videoFile } from '@/lib/storage';

export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

export async function GET(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    const p = await assertOwnerOrAdmin(user, id);
    const [row] = await query<{ duration_sec: number | string | null }>('SELECT duration_sec FROM projects WHERE id = $1', [id]);
    const [source, proxy, numbered] = await Promise.all([videoFile(id, 'source'), videoFile(id, 'proxy'), videoFile(id, 'numbered')]);
    return Response.json({
      id: p.id,
      title: p.title,
      mode: p.mode,
      status: p.status,
      durationSec: row?.duration_sec == null ? null : Number(row.duration_sec),
      hasSource: source !== null,
      hasProxy: proxy !== null,
      hasNumbered: numbered !== null,
    });
  } catch (e) {
    return errorResponse(e);
  }
}

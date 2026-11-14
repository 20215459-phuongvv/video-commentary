import { requireUser } from '@/lib/auth/provider';
import { logActivity } from '@/lib/activity';
import { buildWorkbook } from '@/lib/export/excel';
import { contentDisposition } from '@/lib/export/filename';
import { loadExportRows } from '@/lib/export/rows';
import { HttpError, errorResponse } from '@/lib/http';
import { assertOwnerOrAdmin, parseProjectId } from '@/lib/storage';

export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export async function GET(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    const project = await assertOwnerOrAdmin(user, id);
    const { rows, missing, warnings } = await loadExportRows(id);
    const total = rows.length + missing.length;
    if (new URL(req.url).searchParams.get('check') === '1') {
      return Response.json({ ready: total > 0 && missing.length === 0, missing, warnings });
    }
    if (total === 0) throw new HttpError(409, 'No segments', 'NO_SEGMENTS');
    if (missing.length) return Response.json({ error: 'Some segments have no selected comment', code: 'INCOMPLETE', missing }, { status: 409 });
    const body = await buildWorkbook(rows);
    await logActivity(user, 'project.export', String(id), { segments: rows.length, warnings: warnings.length });
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: { 'Content-Type': XLSX, 'Content-Disposition': contentDisposition(project.title), 'Cache-Control': 'no-store' },
    });
  } catch (e) {
    return errorResponse(e);
  }
}

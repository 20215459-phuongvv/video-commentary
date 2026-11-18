import { errorResponse, HttpError, readJson } from '@/lib/http';
import { requireUser } from '@/lib/auth/provider';
import { assertOwnerOrAdmin, parseProjectId } from '@/lib/storage';
import { logActivity } from '@/lib/activity';
import { applySegmentOp, loadSegments, OP_ACTION, SegmentOp } from '@/lib/segments/apply';
import { query } from '@/db/client';

export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

export async function GET(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    await assertOwnerOrAdmin(user, id);
    return Response.json({ segments: await loadSegments(query, id) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PUT(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    await assertOwnerOrAdmin(user, id);
    const raw = await readJson(req);
    const parsed = SegmentOp.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, 'Invalid request body');
    const op = parsed.data;
    const segments = await applySegmentOp(id, op);
    const detail = op.op === 'replaceAll' ? { count: segments.length } : op.op === 'merge' ? { idx: op.idx } : op.op === 'split' ? { idx: op.idx, atSec: op.atSec } : op.op === 'setExcluded' ? { idx: op.idx, excluded: op.excluded } : { idx: op.idx, startSec: op.startSec };
    await logActivity(user, OP_ACTION[op.op], String(id), detail);
    return Response.json({ segments });
  } catch (e) {
    return errorResponse(e);
  }
}

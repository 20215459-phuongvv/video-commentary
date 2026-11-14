import { assertUploadRequest, errorResponse } from '@/lib/http';
import { requireUser } from '@/lib/auth/provider';
import { assertOwnerOrAdmin, parseProjectId, storeChunk, uploadStatus } from '@/lib/storage';

export const dynamic = 'force-dynamic';

type Ctx = { params: { id: string } };

export async function PUT(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    const project = await assertOwnerOrAdmin(user, id);
    assertUploadRequest(req);
    const q = new URL(req.url).searchParams;
    const result = await storeChunk(
      user,
      project,
      { index: q.get('index'), total: q.get('total'), size: q.get('size'), ext: q.get('ext') },
      req.body,
    );
    return Response.json(result);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function GET(req: Request, { params }: Ctx) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    await assertOwnerOrAdmin(user, id);
    return Response.json(await uploadStatus(id));
  } catch (e) {
    return errorResponse(e);
  }
}

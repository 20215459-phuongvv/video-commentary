import { errorResponse } from '@/lib/http';
import { requireUser } from '@/lib/auth/provider';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    return Response.json({ user: await requireUser(req) });
  } catch (e) {
    return errorResponse(e);
  }
}

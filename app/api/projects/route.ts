import { z } from 'zod';
import { errorResponse, HttpError, readJson } from '@/lib/http';
import { requireUser } from '@/lib/auth/provider';
import { createProject } from '@/lib/storage';
import { query } from '@/db/client';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ title: z.string().trim().min(1).max(200), mode: z.enum(['numbered', 'raw']) });

export async function POST(req: Request) {
  try {
    const user = await requireUser(req);
    const parsed = bodySchema.safeParse(await readJson(req, { lenient: true }));
    if (!parsed.success) throw new HttpError(400, 'Invalid title or mode');
    const id = await createProject(user, parsed.data.title, parsed.data.mode);
    return Response.json({ id });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function GET(req: Request) {
  try {
    const user = await requireUser(req);
    const rows = await query<{ id: number | string; title: string; mode: string; status: string; created_at: Date | string }>(
      `SELECT id, title, mode, status, created_at FROM projects ${user.role === 'admin' ? '' : 'WHERE owner_id = $1'} ORDER BY id DESC LIMIT 200`,
      user.role === 'admin' ? [] : [user.id],
    );
    return Response.json({
      projects: rows.map((r) => ({ id: Number(r.id), title: r.title, mode: r.mode, status: r.status, createdAt: new Date(r.created_at).toISOString() })),
    });
  } catch (e) {
    return errorResponse(e);
  }
}

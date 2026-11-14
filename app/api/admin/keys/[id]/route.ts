import { z } from 'zod';
import { query } from '@/db/client';
import { HttpError, errorResponse, readJson, assertSameOrigin } from '@/lib/http';
import { requireAdmin } from '@/lib/auth/provider';
import { logActivity } from '@/lib/activity';

export const dynamic = 'force-dynamic';

const Body = z.object({ status: z.enum(['active', 'disabled']) });

function parseId(raw: string): number {
  if (!/^\d{1,15}$/.test(raw)) throw new HttpError(400, 'Invalid id');
  return Number(raw);
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  try {
    const admin = await requireAdmin(req);
    const id = parseId(params.id);
    const parsed = Body.safeParse(await readJson(req, { lenient: true }));
    if (!parsed.success) throw new HttpError(400, "status must be 'active' or 'disabled'");
    const enable = parsed.data.status === 'active';
    const rows = await query<{ label: string }>(
      enable
        ? "UPDATE api_keys SET status = 'active', last_error = NULL, cooldown_until = NULL WHERE id = $1 RETURNING label"
        : "UPDATE api_keys SET status = 'disabled' WHERE id = $1 RETURNING label",
      [id],
    );
    if (!rows.length) throw new HttpError(404, 'Key not found');
    await logActivity(admin, enable ? 'admin.key_enable' : 'admin.key_disable', String(id), { label: rows[0].label });
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  try {
    const admin = await requireAdmin(req);
    assertSameOrigin(req);
    const id = parseId(params.id);
    const rows = await query<{ label: string }>('DELETE FROM api_keys WHERE id = $1 RETURNING label', [id]);
    if (!rows.length) throw new HttpError(404, 'Key not found');
    await logActivity(admin, 'admin.key_delete', String(id), { label: rows[0].label });
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

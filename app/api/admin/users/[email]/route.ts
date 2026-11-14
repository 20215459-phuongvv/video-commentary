import { z } from 'zod';
import { tx } from '@/db/client';
import { HttpError, errorResponse, readJson, assertSameOrigin } from '@/lib/http';
import { requireAdmin } from '@/lib/auth/provider';
import { normalizeEmail } from '@/lib/auth/session';
import { logActivity } from '@/lib/activity';
import { lockAllowedEmails } from '@/lib/adminLocks';

export const dynamic = 'force-dynamic';

const Body = z.object({ role: z.enum(['admin', 'user']) });

function emailParam(raw: string): string {
  try {
    return normalizeEmail(decodeURIComponent(raw));
  } catch {
    throw new HttpError(400, 'Invalid email', 'INVALID_USER');
  }
}

/** Runs `fn` under the allowed_emails lock; `leavesNoAdmin` is true when no OTHER admin would remain. */
async function withTarget<T>(email: string, fn: (q: Parameters<Parameters<typeof tx>[0]>[0], target: { role: string }, otherAdmins: number) => Promise<T>): Promise<T> {
  return tx(async (q) => {
    await lockAllowedEmails(q);
    const [target] = await q<{ role: string }>('SELECT role FROM allowed_emails WHERE email = $1', [email]);
    if (!target) throw new HttpError(404, 'User not found', 'USER_NOT_FOUND');
    const [{ n }] = await q<{ n: number }>("SELECT count(*)::int AS n FROM allowed_emails WHERE role = 'admin' AND email <> $1", [email]);
    return fn(q, target, n);
  });
}

export async function PATCH(req: Request, { params }: { params: { email: string } }) {
  try {
    const admin = await requireAdmin(req);
    const email = emailParam(params.email);
    const parsed = Body.safeParse(await readJson(req, { lenient: true }));
    if (!parsed.success) throw new HttpError(400, 'Invalid role', 'INVALID_USER');
    const { role } = parsed.data;
    await withTarget(email, async (q, target, others) => {
      if (target.role === 'admin' && role !== 'admin' && others === 0) throw new HttpError(409, 'Cannot demote the last admin', 'LAST_ADMIN');
      await q('UPDATE allowed_emails SET role = $2 WHERE email = $1', [email, role]);
    });
    await logActivity(admin, 'admin.user_role', email, { role });
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(req: Request, { params }: { params: { email: string } }) {
  try {
    const admin = await requireAdmin(req);
    assertSameOrigin(req);
    const email = emailParam(params.email);
    await withTarget(email, async (q, target, others) => {
      if (target.role === 'admin' && others === 0) throw new HttpError(409, 'Cannot remove the last admin', 'LAST_ADMIN');
      await q('DELETE FROM allowed_emails WHERE email = $1', [email]);
    });
    await logActivity(admin, 'admin.user_remove', email);
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

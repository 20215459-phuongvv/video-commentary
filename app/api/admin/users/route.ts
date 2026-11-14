import { z } from 'zod';
import { query, tx } from '@/db/client';
import { HttpError, errorResponse, readJson } from '@/lib/http';
import { requireAdmin } from '@/lib/auth/provider';
import { normalizeEmail } from '@/lib/auth/session';
import { logActivity } from '@/lib/activity';
import { lockAllowedEmails } from '@/lib/adminLocks';

export const dynamic = 'force-dynamic';

const Body = z.object({ email: z.string().trim().max(254).email(), role: z.enum(['admin', 'user']) });

type Row = { email: string; role: 'admin' | 'user'; added_by: string | null; created_at: Date | string };

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const rows = await query<Row>('SELECT email, role, added_by, created_at FROM allowed_emails ORDER BY created_at, email');
    return Response.json({
      users: rows.map((r) => ({ email: r.email, role: r.role, addedBy: r.added_by, createdAt: new Date(r.created_at).toISOString() })),
    });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  try {
    const admin = await requireAdmin(req);
    const parsed = Body.safeParse(await readJson(req, { lenient: true }));
    if (!parsed.success) throw new HttpError(400, 'Invalid email or role', 'INVALID_USER');
    const email = normalizeEmail(parsed.data.email);
    const { role } = parsed.data;
    const row = await tx(async (q) => {
      await lockAllowedEmails(q);
      const dup = await q('SELECT 1 FROM allowed_emails WHERE email = $1', [email]);
      if (dup.length) throw new HttpError(409, 'Email already exists', 'EMAIL_EXISTS');
      const [r] = await q<Row>(
        'INSERT INTO allowed_emails (email, role, added_by) VALUES ($1, $2, $3) RETURNING email, role, added_by, created_at',
        [email, role, admin.email],
      );
      return r;
    });
    await logActivity(admin, 'admin.user_add', email, { role });
    return Response.json(
      { user: { email: row.email, role: row.role, addedBy: row.added_by, createdAt: new Date(row.created_at).toISOString() } },
      { status: 201 },
    );
  } catch (e) {
    return errorResponse(e);
  }
}

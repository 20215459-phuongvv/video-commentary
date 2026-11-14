import { query } from '@/db/client';
import type { SessionUser } from '@/lib/auth/types';

export const LOGS_PAGE_SIZE = 50;

export type ActivityRow = {
  id: number;
  userId: number | null;
  userEmail: string | null;
  action: string;
  target: string | null;
  detail: unknown;
  createdAt: string;
};

export type ActivityFilter = { from?: string; to?: string; userId?: number; action?: string; page: number };

/** Records an activity row. Never throws: failures are logged and swallowed. */
export async function logActivity(
  user: SessionUser | null,
  action: string,
  target?: string,
  detail?: object,
): Promise<void> {
  try {
    await query('INSERT INTO activity_logs (user_id, action, target, detail) VALUES ($1, $2, $3, $4)', [
      user?.id ?? null,
      action,
      target ?? null,
      detail === undefined ? null : JSON.stringify(detail),
    ]);
  } catch (e) {
    console.error('logActivity failed', e);
  }
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export async function listActivity(f: ActivityFilter): Promise<{ rows: ActivityRow[]; total: number }> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (f.from) add('l.created_at >= ?::timestamptz', f.from);
  if (f.to) {
    // A date-only "to" includes that whole day.
    if (DATE_ONLY.test(f.to)) add('l.created_at < (?::date + 1)::timestamptz', f.to);
    else add('l.created_at <= ?::timestamptz', f.to);
  }
  if (f.userId !== undefined) add('l.user_id = ?', f.userId);
  if (f.action) add('l.action = ?', f.action);
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [{ count }] = await query<{ count: number }>(`SELECT count(*)::int AS count FROM activity_logs l ${w}`, params);
  const rows = await query<{
    id: number;
    user_id: number | null;
    email: string | null;
    action: string;
    target: string | null;
    detail: unknown;
    created_at: Date | string;
  }>(
    `SELECT l.id, l.user_id, u.email, l.action, l.target, l.detail, l.created_at
       FROM activity_logs l LEFT JOIN users u ON u.id = l.user_id ${w}
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT ${LOGS_PAGE_SIZE} OFFSET ${(f.page - 1) * LOGS_PAGE_SIZE}`,
    params,
  );
  return {
    total: count,
    rows: rows.map((r) => ({
      id: Number(r.id),
      userId: r.user_id === null ? null : Number(r.user_id),
      userEmail: r.email,
      action: r.action,
      target: r.target,
      detail: r.detail,
      createdAt: new Date(r.created_at).toISOString(),
    })),
  };
}

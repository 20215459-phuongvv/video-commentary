import { z } from 'zod';
import { query } from '@/db/client';
import { HttpError, errorResponse } from '@/lib/http';
import { requireAdmin } from '@/lib/auth/provider';

export const dynamic = 'force-dynamic';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const dateParam = z
  .string()
  .refine((s) => DATE_ONLY.test(s) || z.string().datetime({ offset: true }).safeParse(s).success, 'invalid date')
  .refine((s) => !Number.isNaN(Date.parse(s)), 'invalid date');
const Query = z.object({ from: dateParam.optional(), to: dateParam.optional() });

type Agg = { input_tokens: number; output_tokens: number; calls: number };

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const raw = Object.fromEntries([...new URL(req.url).searchParams].filter(([, v]) => v !== ''));
    const parsed = Query.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, 'Invalid query parameters');
    const { from, to } = parsed.data;

    const where: string[] = [];
    const params: unknown[] = [];
    if (from) {
      params.push(from);
      where.push(`l.created_at >= $${params.length}::timestamptz`);
    }
    if (to) {
      params.push(to);
      // A date-only "to" includes that whole day.
      where.push(
        DATE_ONLY.test(to)
          ? `l.created_at < ($${params.length}::date + 1)::timestamptz`
          : `l.created_at <= $${params.length}::timestamptz`,
      );
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const agg =
      'coalesce(sum(l.input_tokens), 0)::bigint AS input_tokens, coalesce(sum(l.output_tokens), 0)::bigint AS output_tokens, count(*)::int AS calls';

    const byKey = await query<Agg & { api_key_id: number | null; label: string | null }>(
      `SELECT l.api_key_id, k.label, ${agg} FROM usage_logs l LEFT JOIN api_keys k ON k.id = l.api_key_id ${w}
        GROUP BY l.api_key_id, k.label ORDER BY sum(l.input_tokens + l.output_tokens) DESC, l.api_key_id`,
      params,
    );
    const byUser = await query<Agg & { user_id: number | null; email: string | null }>(
      `SELECT l.user_id, u.email, ${agg} FROM usage_logs l LEFT JOIN users u ON u.id = l.user_id ${w}
        GROUP BY l.user_id, u.email ORDER BY sum(l.input_tokens + l.output_tokens) DESC, l.user_id`,
      params,
    );
    const shape = (r: Agg) => ({
      inputTokens: Number(r.input_tokens),
      outputTokens: Number(r.output_tokens),
      calls: r.calls,
    });
    const total = byKey.reduce(
      (t, r) => ({
        inputTokens: t.inputTokens + Number(r.input_tokens),
        outputTokens: t.outputTokens + Number(r.output_tokens),
        calls: t.calls + r.calls,
      }),
      { inputTokens: 0, outputTokens: 0, calls: 0 },
    );
    return Response.json({
      total,
      byKey: byKey.map((r) => ({ apiKeyId: r.api_key_id, label: r.label, ...shape(r) })),
      byUser: byUser.map((r) => ({ userId: r.user_id, email: r.email, ...shape(r) })),
    });
  } catch (e) {
    return errorResponse(e);
  }
}

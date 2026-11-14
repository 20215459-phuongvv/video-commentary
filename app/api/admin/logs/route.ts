import { z } from 'zod';
import { HttpError, errorResponse } from '@/lib/http';
import { requireAdmin } from '@/lib/auth/provider';
import { listActivity } from '@/lib/activity';

export const dynamic = 'force-dynamic';

const dateParam = z
  .string()
  .refine((s) => /^\d{4}-\d{2}-\d{2}$/.test(s) || z.string().datetime({ offset: true }).safeParse(s).success, 'invalid date')
  .refine((s) => !Number.isNaN(Date.parse(s)), 'invalid date');

const Query = z.object({
  from: dateParam.optional(),
  to: dateParam.optional(),
  userId: z.coerce.number().int().positive().optional(),
  action: z.string().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const raw = Object.fromEntries([...new URL(req.url).searchParams].filter(([, v]) => v !== ''));
    const parsed = Query.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, 'Invalid query parameters');
    return Response.json(await listActivity(parsed.data));
  } catch (e) {
    return errorResponse(e);
  }
}

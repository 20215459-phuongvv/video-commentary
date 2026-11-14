import { SESSION_COOKIE, clearCookie } from '@/lib/auth/session';
import { getCurrentUser } from '@/lib/auth/provider';
import { logActivity } from '@/lib/activity';
import { assertSameOrigin, errorResponse } from '@/lib/http';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
  } catch (e) {
    return errorResponse(e);
  }
  // Best effort: logout must succeed even if the session is already invalid.
  const user = await getCurrentUser(req).catch(() => null);
  if (user) await logActivity(user, 'auth.logout', user.email);
  const res = Response.json({ ok: true });
  res.headers.append('Set-Cookie', clearCookie(SESSION_COOKIE));
  return res;
}

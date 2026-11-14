import { query } from '@/db/client';
import { getConfig } from '@/lib/config';
import { HttpError } from '@/lib/http';
import { normalizeEmail } from './session';
import { testProvider } from './test-provider';
import { googleProvider } from './google-provider';

import type { SessionUser } from './types';
export type { SessionUser };

export interface AuthProvider {
  getUser(req: Request): Promise<SessionUser | null>;
}

export async function isEmailAllowed(email: string): Promise<boolean> {
  const rows = await query('SELECT 1 FROM allowed_emails WHERE email = $1', [normalizeEmail(email)]);
  return rows.length > 0;
}

/**
 * Resolve the user row for an email, creating/refreshing it.
 * The role is passed in by the caller (from allowed_emails or the test fixture), never from a cookie.
 */
export async function upsertUser(email: string, role: 'admin' | 'user', name?: string | null): Promise<SessionUser> {
  const e = normalizeEmail(email);
  const rows = await query<{ id: number; email: string; name: string | null; role: 'admin' | 'user' }>(
    `INSERT INTO users (email, name, role) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, name = COALESCE(EXCLUDED.name, users.name)
     RETURNING id, email, name, role`,
    [e, name ?? null, role],
  );
  const r = rows[0];
  return { id: r.id, email: r.email, name: r.name || r.email, role: r.role };
}

function getProvider(): AuthProvider {
  return getConfig().mode === 'test' ? testProvider : googleProvider;
}

/** Null when not signed in. Throws HttpError(403) when signed in with an email that is no longer allowed. */
export function getCurrentUser(req: Request): Promise<SessionUser | null> {
  return getProvider().getUser(req);
}

export async function requireUser(req: Request): Promise<SessionUser> {
  const user = await getCurrentUser(req);
  if (!user) throw new HttpError(401, 'Not authenticated');
  return user;
}

export async function requireAdmin(req: Request): Promise<SessionUser> {
  const user = await requireUser(req);
  if (user.role !== 'admin') throw new HttpError(403, 'Admin only');
  return user;
}

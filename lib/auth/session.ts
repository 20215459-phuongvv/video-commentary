import { SignJWT, jwtVerify } from 'jose';
import { getConfig } from '@/lib/config';

export const SESSION_COOKIE = 'vc_session';
export const STATE_COOKIE = 'vc_oauth_state';
export const SESSION_MAX_AGE = 7 * 24 * 60 * 60;

const key = () => new TextEncoder().encode(getConfig().sessionSecret);

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Signed session token. Holds the email only; role is always looked up server-side. */
export async function signSession(email: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(normalizeEmail(email))
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE}s`)
    .sign(key());
}

/** Returns the email in a valid, unexpired token, else null. */
export async function verifySession(token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, key(), { algorithms: ['HS256'] });
    return typeof payload.sub === 'string' && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function serializeCookie(name: string, value: string, maxAge: number): string {
  const secure = getConfig().mode === 'production' ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export const clearCookie = (name: string) => serializeCookie(name, '', 0);

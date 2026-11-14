import { randomBytes, timingSafeEqual } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { query } from '@/db/client';
import { getConfig } from '@/lib/config';
import { HttpError } from '@/lib/http';
import { logActivity } from '@/lib/activity';
import type { AuthProvider } from './provider';
import { upsertUser } from './provider';
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  STATE_COOKIE,
  clearCookie,
  normalizeEmail,
  readCookie,
  serializeCookie,
  signSession,
  verifySession,
} from './session';

export type ExchangeCode = (code: string, redirectUri: string) => Promise<{ email: string; name: string }>;

const CALLBACK_PATH = '/api/auth/callback';
/** Base for redirects: APP_URL when configured (not spoofable via Host), else the request URL. */
const baseUrl = (req: Request) => getConfig().appUrl ?? req.url;
const redirectUri = (req: Request) => new URL(CALLBACK_PATH, baseUrl(req)).toString();

function oauthClient(redirect: string): OAuth2Client {
  const { googleClientId, googleClientSecret } = getConfig();
  return new OAuth2Client(googleClientId, googleClientSecret, redirect);
}

/** Real Google code exchange. Tests inject a fake instead. */
export const exchangeCode: ExchangeCode = async (code, redirect) => {
  const client = oauthClient(redirect);
  const { tokens } = await client.getToken(code);
  if (!tokens.id_token) throw new Error('No id_token from Google');
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: getConfig().googleClientId });
  const p = ticket.getPayload();
  if (!p?.email || !p.email_verified) throw new Error('Google email missing or unverified');
  return { email: p.email, name: p.name || p.email };
};

/** MODE=production: signed session cookie, re-checked against allowed_emails on every request. */
export const googleProvider: AuthProvider = {
  async getUser(req) {
    const token = readCookie(req, SESSION_COOKIE);
    if (!token) return null;
    const email = await verifySession(token);
    if (!email) return null;
    const rows = await query<{ role: 'admin' | 'user' }>('SELECT role FROM allowed_emails WHERE email = $1', [
      normalizeEmail(email),
    ]);
    if (rows.length === 0) throw new HttpError(403, 'Email not allowed');
    return upsertUser(email, rows[0].role);
  },
};

function redirectTo(req: Request, path: string, cookies: string[]): Response {
  // Only fixed, same-origin paths are ever used as redirect targets.
  const res = new Response(null, { status: 302, headers: { Location: new URL(path, baseUrl(req)).toString() } });
  for (const c of cookies) res.headers.append('Set-Cookie', c);
  return res;
}

/** GET /api/auth/google: set state cookie, redirect to Google. */
export function startLogin(req: Request): Response {
  const state = randomBytes(24).toString('hex');
  const url = oauthClient(redirectUri(req)).generateAuthUrl({
    scope: ['openid', 'email', 'profile'],
    state,
    prompt: 'select_account',
  });
  const res = new Response(null, { status: 302, headers: { Location: url } });
  res.headers.append('Set-Cookie', serializeCookie(STATE_COOKIE, state, 600));
  return res;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** GET /api/auth/callback. `exchange` is injectable for tests. */
export async function handleCallback(req: Request, exchange: ExchangeCode = exchangeCode): Promise<Response> {
  const url = new URL(req.url);
  const clearState = clearCookie(STATE_COOKIE);
  const fail = (code: string) => redirectTo(req, `/login?error=${code}`, [clearState]);

  if (url.searchParams.get('error')) return fail('denied');
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const stateCookie = readCookie(req, STATE_COOKIE);
  if (!code || !state || !stateCookie || !safeEqual(state, stateCookie)) return fail('invalid_state');

  let profile: { email: string; name: string };
  try {
    profile = await exchange(code, redirectUri(req));
  } catch (e) {
    console.error('Google code exchange failed', e);
    return fail('exchange_failed');
  }

  const email = normalizeEmail(profile.email);
  const rows = await query<{ role: 'admin' | 'user' }>('SELECT role FROM allowed_emails WHERE email = $1', [email]);
  if (rows.length === 0) {
    await logActivity(null, 'auth.login_denied', email);
    return fail('not_allowed');
  }
  const user = await upsertUser(email, rows[0].role, profile.name);
  await logActivity(user, 'auth.login', email);

  const token = await signSession(email);
  return redirectTo(req, '/', [serializeCookie(SESSION_COOKIE, token, SESSION_MAX_AGE), clearState]);
}

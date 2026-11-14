export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    /** Stable machine-readable reason the UI maps to Vietnamese text. */
    public code?: string,
    /** Optional name of the offending input field. */
    public field?: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/** Turn any thrown value into a JSON Response; unknown errors become a generic 500. */
export function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) return Response.json({ error: e.message, ...(e.code ? { code: e.code } : {}), ...(e.field ? { field: e.field } : {}) }, { status: e.status });
  console.error(e);
  return Response.json({ error: 'Internal server error' }, { status: 500 });
}

/** Origin the app is served from, per APP_URL (lowercased), when configured. */
function appOrigin(): string | undefined {
  const v = process.env.APP_URL?.trim().replace(/\/$/, '');
  if (!v) return undefined;
  try {
    return new URL(v).origin.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * CSRF guard for every state-changing request: when the browser sent an `Origin` header, it must be
 * this app (the request Host, or APP_URL behind a reverse proxy). Otherwise 403 BAD_ORIGIN. A missing
 * Origin passes (non-browser clients; same-origin browsers always send it on POST/PUT/PATCH/DELETE).
 */
export function assertSameOrigin(req: Request): void {
  const origin = req.headers.get('origin');
  if (origin === null) return;
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    throw new HttpError(403, 'Cross-origin request rejected', 'BAD_ORIGIN');
  }
  const host = (req.headers.get('host') ?? new URL(req.url).host).toLowerCase();
  if (o.host.toLowerCase() === host) return;
  if (appOrigin() !== undefined && o.origin.toLowerCase() === appOrigin()) return;
  throw new HttpError(403, 'Cross-origin request rejected', 'BAD_ORIGIN');
}

const isJsonType = (ct: string | null) => (ct ?? '').split(';')[0].trim().toLowerCase() === 'application/json';

/**
 * Read a JSON request body. Requires `Content-Type: application/json` (415 UNSUPPORTED_MEDIA_TYPE
 * otherwise): a cross-site page can only send text/plain, form or multipart bodies without a CORS
 * preflight, which this app never allows. Also runs the Origin check. `allowEmpty` returns {} for an
 * empty body (the content type is still required, so an empty cross-site POST cannot start a job).
 * `lenient` returns null instead of throwing 400 for an empty/invalid body (the caller's schema then
 * reports its own 400 with its own code).
 */
export async function readJson(req: Request, opts: { allowEmpty?: boolean; lenient?: boolean } = {}): Promise<unknown> {
  assertSameOrigin(req);
  if (!isJsonType(req.headers.get('content-type'))) {
    throw new HttpError(415, 'Content-Type must be application/json', 'UNSUPPORTED_MEDIA_TYPE');
  }
  const text = await req.text();
  if (!text.trim()) {
    if (opts.allowEmpty) return {};
    if (opts.lenient) return null;
    throw new HttpError(400, 'Invalid JSON body');
  }
  try {
    return JSON.parse(text);
  } catch {
    if (opts.lenient) return null;
    throw new HttpError(400, 'Invalid JSON body');
  }
}

/**
 * Binary chunk upload: requires `X-Requested-With: fetch` or `Content-Type: application/octet-stream`
 * (neither can be sent cross-site without a preflight), plus the Origin check.
 */
export function assertUploadRequest(req: Request): void {
  assertSameOrigin(req);
  const xrw = req.headers.get('x-requested-with')?.toLowerCase();
  const ct = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (xrw === 'fetch' || ct === 'application/octet-stream') return;
  throw new HttpError(415, 'Upload requires X-Requested-With: fetch or application/octet-stream', 'UNSUPPORTED_MEDIA_TYPE');
}

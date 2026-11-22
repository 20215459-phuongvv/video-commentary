/**
 * Interfaces
 *
 *   Part = { text } | { localPath, fileUri?, mimeType?, fileKeyId? }
 *     A file part always carries its local path. fileUri/mimeType/fileKeyId come from a
 *     previous uploadVideo(). The Gemini File API is key-scoped, so the pool prefers key
 *     `fileKeyId`; if another key ends up serving the call (owner failed, cooling down or
 *     disabled) it re-uploads `localPath` with that key. A file part with no fileUri is uploaded.
 *   GenerateRequest = { model, parts: Part[], responseSchema?, systemInstruction? }
 *   pool.generate(req, { userId, projectId? }) -> { text, inputTokens, outputTokens, apiKeyId }
 *   pool.uploadVideo(path, ctx)               -> { fileUri, mimeType, apiKeyId }
 *
 * A pool-level cache (localPath -> latest {fileUri, mimeType, apiKeyId}) overrides the caller's
 * fileUri/fileKeyId and is refreshed after every (re-)upload; generate() also returns the current
 * `file` info so callers can persist it. A 403 on a request with file parts is treated as "file
 * unusable" (Gemini answers 403 for expired files): the key is NOT disabled; the stale cache entry is
 * dropped and the file re-uploaded (same key, then other keys), within the attempt budget. Only 401,
 * or 403 on a request with no file parts, disables a key.
 *
 * Key selection: among status='active' keys whose cooldown_until is null/past, least recently
 * used first. Last-use is tracked in memory (a counter bumped at selection), so it resets on
 * restart (ties then break by lowest id) and is per process. Cooldown/disabled state is in the DB.
 * Errors: 429 -> cooldown_until = now + cooldownMs, next key; 401/403 -> status='disabled' +
 * last_error, next key; transient -> up to 2 retries on the same key (backoff), then next key.
 * Total transport attempts per call are capped at (usable keys + 2). No usable key left ->
 * NoKeyAvailableError (or the last transient error if transient failures caused the exhaustion).
 */
import { query } from '@/db/client';
import { decryptKey } from './crypto';
import {
  AuthError,
  RateLimitError,
  RealGeminiTransport,
  TransientError,
  mapError,
  type GeminiTransport,
  type TransportPart,
} from './client';

export type Part =
  | { text: string }
  | { localPath: string; fileUri?: string; mimeType?: string; fileKeyId?: number }
  | { inlineData: string; mimeType: string };

export type GenerateRequest = {
  model: string;
  parts: Part[];
  responseSchema?: object;
  systemInstruction?: string;
};
export type PoolContext = { userId: number; projectId?: number };
export type FileInfo = { fileUri: string; mimeType: string; apiKeyId: number };
export type GenerateResult = {
  text: string;
  inputTokens: number;
  outputTokens: number;
  apiKeyId: number;
  /** Current uploaded-file info for the first file part, if any (persist it for later calls). */
  file?: FileInfo & { localPath: string };
};
export type UploadResult = { fileUri: string; mimeType: string; apiKeyId: number };

export const DEFAULT_COOLDOWN_MS = 60_000;
const MAX_TRANSIENT_RETRIES = 2;

export class NoKeyAvailableError extends Error {
  name = 'NoKeyAvailableError';
  constructor(
    public total: number,
    public disabled: number,
    public coolingDown: number,
  ) {
    super(`No Gemini API key available: ${total} total, ${disabled} disabled, ${coolingDown} cooling down`);
  }
}

export type PoolOptions = {
  transport?: GeminiTransport;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  cooldownMs?: number;
};

/** Internal: the file was rejected; `retrySameKey` means re-upload and try this key again. */
class FileRejectedError extends Error {
  constructor(public retrySameKey: boolean, public cause: unknown) {
    super('file rejected');
  }
}

type KeyRow = { id: number; key_ciphertext: string };

export class GeminiPool {
  private transport: GeminiTransport;
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;
  private cooldownMs: number;
  private files = new Map<string, FileInfo>();
  /** fileUris Gemini rejected; ignored when they come back in caller-supplied info. */
  private staleUris = new Set<string>();
  private lastUsed = new Map<number, number>();
  private tick = 0;

  constructor(opts: PoolOptions = {}) {
    this.transport = opts.transport ?? new RealGeminiTransport();
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
    this.cooldownMs = opts.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  }

  async generate(req: GenerateRequest, ctx: PoolContext): Promise<GenerateResult> {
    type FilePart = Extract<Part, { localPath: string }>;
    const fileParts = req.parts.filter((p): p is FilePart => 'localPath' in p);
    // Cache wins over the caller's (possibly stale) info.
    const info = (p: FilePart): FileInfo | undefined => {
      const c = this.files.get(p.localPath);
      if (c) return c;
      return p.fileUri && p.fileKeyId !== undefined && !this.staleUris.has(p.fileUri)
        ? { fileUri: p.fileUri, mimeType: p.mimeType ?? 'video/mp4', apiKeyId: p.fileKeyId }
        : undefined;
    };
    const prefer = fileParts.map(info).find((i) => i)?.apiKeyId;
    const fresh = new Set<string>(); // `${keyId}:${path}` uploaded during this call

    const { value, keyId } = await this.withKey(prefer, async (key) => {
      const parts: TransportPart[] = [];
      for (const p of req.parts) {
        if ('text' in p) {
          parts.push({ text: p.text });
          continue;
        }
        if ('inlineData' in p) {
          parts.push({ inlineData: p.inlineData, mimeType: p.mimeType });
          continue;
        }
        let f = info(p);
        if (!f || f.apiKeyId !== key.id) {
          const up = await this.transport.uploadFile(key.apiKey, p.localPath);
          f = { ...up, apiKeyId: key.id };
          this.files.set(p.localPath, f);
          fresh.add(`${key.id}:${p.localPath}`);
        } else if (!this.files.has(p.localPath)) {
          this.files.set(p.localPath, f); // seed from caller info so 403 handling and `file` work
        }
        parts.push({ fileUri: f.fileUri, mimeType: f.mimeType });
      }
      try {
        return await this.transport.generate(key.apiKey, {
          model: req.model,
          parts,
          responseSchema: req.responseSchema,
          systemInstruction: req.systemInstruction,
        });
      } catch (raw) {
        const e = mapError(raw);
        if (e instanceof AuthError && e.status === 403 && fileParts.length > 0) {
          // Possibly an expired/inaccessible file, not a bad key. Drop the cached file(s) for this key.
          let reused = false;
          for (const p of fileParts) {
            const f = this.files.get(p.localPath);
            if (f?.apiKeyId === key.id) {
              if (!fresh.has(`${key.id}:${p.localPath}`)) reused = true;
              this.staleUris.add(f.fileUri);
              this.files.delete(p.localPath);
            }
          }
          throw new FileRejectedError(reused, e);
        }
        throw e;
      }
    });

    const inputTokens = value.usage.inputTokens;
    const outputTokens = value.usage.outputTokens;
    try {
      await query(
        'INSERT INTO usage_logs (api_key_id, user_id, project_id, model, input_tokens, output_tokens) VALUES ($1, $2, $3, $4, $5, $6)',
        [keyId, ctx.userId, ctx.projectId ?? null, req.model, inputTokens, outputTokens],
      );
    } catch (e) {
      console.error('usage_logs insert failed (response kept)', e);
    }
    const first = fileParts.find((p) => this.files.has(p.localPath));
    const file = first ? { localPath: first.localPath, ...this.files.get(first.localPath)! } : undefined;
    return { text: value.text, inputTokens, outputTokens, apiKeyId: keyId, ...(file ? { file } : {}) };
  }

  async uploadVideo(path: string, _ctx: PoolContext): Promise<UploadResult> {
    const { value, keyId } = await this.withKey(undefined, (key) => this.transport.uploadFile(key.apiKey, path));
    return { fileUri: value.fileUri, mimeType: value.mimeType, apiKeyId: keyId };
  }

  private async usableKeys(): Promise<KeyRow[]> {
    return query<KeyRow>(
      "SELECT id, key_ciphertext FROM api_keys WHERE status = 'active' AND (cooldown_until IS NULL OR cooldown_until <= $1) ORDER BY id",
      [new Date(this.now())],
    );
  }

  private async noKeyError(): Promise<NoKeyAvailableError> {
    const [c] = await query<{ total: number; disabled: number; cooling: number }>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE status <> 'active')::int AS disabled,
              count(*) FILTER (WHERE status = 'active' AND cooldown_until > $1)::int AS cooling
         FROM api_keys`,
      [new Date(this.now())],
    );
    return new NoKeyAvailableError(c.total, c.disabled, c.cooling);
  }

  private async withKey<T>(
    prefer: number | undefined,
    fn: (key: { id: number; apiKey: string }) => Promise<T>,
  ): Promise<{ value: T; keyId: number }> {
    const excluded = new Set<number>();
    let budget: number | null = null;
    let attempts = 0;
    let transientErr: unknown = null;
    let fileErr: unknown = null;

    for (;;) {
      const candidates = (await this.usableKeys()).filter((k) => !excluded.has(k.id));
      budget ??= candidates.length + 2;
      if (candidates.length === 0 || attempts >= budget) {
        if (transientErr) throw transientErr;
        if (fileErr) throw fileErr;
        throw await this.noKeyError();
      }
      const key =
        candidates.find((k) => k.id === prefer) ??
        candidates.reduce((best, k) => ((this.lastUsed.get(k.id) ?? 0) < (this.lastUsed.get(best.id) ?? 0) ? k : best));
      this.lastUsed.set(key.id, ++this.tick);
      const apiKey = decryptKey(key.key_ciphertext);

      let keepKey = false;
      for (let retry = 0; ; retry++) {
        if (attempts >= budget) break;
        attempts++;
        try {
          return { value: await fn({ id: key.id, apiKey }), keyId: key.id };
        } catch (raw) {
          if (raw instanceof FileRejectedError) {
            fileErr = raw.cause;
            keepKey = raw.retrySameKey; // stale file: re-upload with this key; otherwise try another key
            break;
          }
          const e = mapError(raw);
          if (e instanceof TransientError) {
            transientErr = e;
            if (retry < MAX_TRANSIENT_RETRIES && attempts < budget) {
              await this.sleep(200 * 2 ** retry);
              continue;
            }
            break;
          }
          if (e instanceof RateLimitError) {
            await query('UPDATE api_keys SET cooldown_until = $2 WHERE id = $1', [
              key.id,
              new Date(this.now() + this.cooldownMs),
            ]);
            break;
          }
          if (e instanceof AuthError) {
            await query("UPDATE api_keys SET status = 'disabled', last_error = $2 WHERE id = $1", [
              key.id,
              e.message.slice(0, 500),
            ]);
            break;
          }
          throw e;
        }
      }
      if (!keepKey) excluded.add(key.id);
    }
  }
}

let shared: GeminiPool | null = null;
export function getPool(): GeminiPool {
  return (shared ??= new GeminiPool());
}

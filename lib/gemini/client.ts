/** Transport layer for Gemini. The pool only talks to the GeminiTransport interface. */

export class RateLimitError extends Error {
  name = 'RateLimitError';
}
/** 401/403: the key itself is bad. */
export class AuthError extends Error {
  name = 'AuthError';
  /** 401 or 403 when known. A 403 on a request carrying a file may just be a stale file URI. */
  constructor(
    message?: string,
    public status?: 401 | 403,
  ) {
    super(message);
  }
}
/** 5xx / network failures: worth retrying. */
export class TransientError extends Error {
  name = 'TransientError';
}

export type TransportPart = { text: string } | { fileUri: string; mimeType: string } | { inlineData: string; mimeType: string };

export type TransportRequest = {
  model: string;
  parts: TransportPart[];
  responseSchema?: object;
  systemInstruction?: string;
};

export interface GeminiTransport {
  generate(
    apiKey: string,
    req: TransportRequest,
  ): Promise<{ text: string; usage: { inputTokens: number; outputTokens: number } }>;
  uploadFile(apiKey: string, path: string): Promise<{ fileUri: string; mimeType: string }>;
}

function statusOf(e: unknown): number | undefined {
  const s = (e as { status?: unknown; code?: unknown })?.status ?? (e as { code?: unknown })?.code;
  return typeof s === 'number' ? s : undefined;
}

/** Map an SDK error to a typed error. Unknown errors without a status are treated as network failures. */
export function mapError(e: unknown): Error {
  if (e instanceof RateLimitError || e instanceof AuthError || e instanceof TransientError) return e;
  const status = statusOf(e);
  const msg = e instanceof Error ? e.message : String(e);
  if (status === 429) return new RateLimitError(msg);
  if (status === 401 || status === 403) return new AuthError(msg, status);
  if (status === undefined || status >= 500) return new TransientError(msg);
  return e instanceof Error ? e : new Error(msg);
}

/** The subset of the @google/genai client used here (injectable for tests). */
export type GeminiSdk = {
  models: { generateContent(params: any): Promise<any> };
  files: { upload(params: any): Promise<any>; get(params: any): Promise<any> };
};

export const GENERATE_TIMEOUT_MS = 15 * 60 * 1000;
export const UPLOAD_TIMEOUT_MS = 20 * 60 * 1000;
const POLL_MS = 2000;

export type RealTransportOptions = {
  /** Per generateContent call (default 10 min). */
  generateTimeoutMs?: number;
  /** Upload plus waiting for the file to become ACTIVE (default 20 min). */
  uploadTimeoutMs?: number;
  pollMs?: number;
  sdk?: (apiKey: string) => Promise<GeminiSdk>;
};

/**
 * Run `fn` with a deadline. On timeout the returned promise rejects with a TransientError (the pool
 * retries it within its attempt budget) and `signal` is aborted so the SDK drops the request. The
 * rejection does not depend on the SDK honouring the signal, so a hung call can never stall the worker.
 */
async function withTimeout<T>(ms: number, message: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TransientError(message));
      ac.abort();
    }, ms);
  });
  try {
    return await Promise.race([fn(ac.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done);
  });

export class RealGeminiTransport implements GeminiTransport {
  private readonly generateTimeoutMs: number;
  private readonly uploadTimeoutMs: number;
  private readonly pollMs: number;
  private readonly sdk: (apiKey: string) => Promise<GeminiSdk>;

  constructor(opts: RealTransportOptions = {}) {
    this.generateTimeoutMs = opts.generateTimeoutMs ?? GENERATE_TIMEOUT_MS;
    this.uploadTimeoutMs = opts.uploadTimeoutMs ?? UPLOAD_TIMEOUT_MS;
    this.pollMs = opts.pollMs ?? POLL_MS;
    this.sdk =
      opts.sdk ??
      (async (apiKey) => {
        const { GoogleGenAI } = await import('@google/genai');
        return new GoogleGenAI({ apiKey }) as unknown as GeminiSdk;
      });
  }

  async generate(apiKey: string, req: TransportRequest) {
    try {
      const ai = await this.sdk(apiKey);
      const res = await withTimeout(this.generateTimeoutMs, 'Gemini request timed out', (abortSignal) =>
        ai.models.generateContent({
          model: req.model,
          contents: [
            {
              role: 'user',
              parts: req.parts.map((p) =>
                'text' in p
                  ? { text: p.text }
                  : 'inlineData' in p
                    ? { inlineData: { data: p.inlineData, mimeType: p.mimeType } }
                    : { fileData: { fileUri: p.fileUri, mimeType: p.mimeType } },
              ),
            },
          ],
          config: {
            abortSignal,
            ...(req.systemInstruction ? { systemInstruction: req.systemInstruction } : {}),
            ...(req.responseSchema
              ? { responseMimeType: 'application/json', responseJsonSchema: req.responseSchema }
              : {}),
          },
        }),
      );
      const u = (res.usageMetadata ?? {}) as {
        promptTokenCount?: number;
        toolUsePromptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
      };
      return {
        text: (res.text as string | undefined) ?? '',
        usage: {
          // Tool-use prompt tokens are fed back to the model as input and billed as input.
          inputTokens: (u.promptTokenCount ?? 0) + (u.toolUsePromptTokenCount ?? 0),
          // Thinking tokens are billed as output.
          outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
        },
      };
    } catch (e) {
      throw mapError(e);
    }
  }

  async uploadFile(apiKey: string, path: string) {
    try {
      const ai = await this.sdk(apiKey);
      return await withTimeout(this.uploadTimeoutMs, 'Gemini upload timed out', async (abortSignal) => {
        let f = await ai.files.upload({ file: path, config: { abortSignal } });
        // Video files are processed asynchronously; wait until ACTIVE (bounded by the upload deadline).
        while (f.state === 'PROCESSING' && f.name && !abortSignal.aborted) {
          await wait(this.pollMs, abortSignal);
          if (abortSignal.aborted) break;
          f = await ai.files.get({ name: f.name, config: { abortSignal } });
        }
        if (f.state === 'FAILED') throw new TransientError('Gemini file processing failed');
        if (f.state === 'PROCESSING') throw new TransientError('Gemini file still processing');
        if (!f.uri || !f.mimeType) throw new TransientError('Gemini file upload returned no uri');
        return { fileUri: f.uri as string, mimeType: f.mimeType as string };
      });
    } catch (e) {
      throw mapError(e);
    }
  }
}

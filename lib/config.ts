import { z } from 'zod';

// Treat empty strings (e.g. blank lines in .env) as unset.
const optional = z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional());

// APP_URL: public origin of the app (http/https, no path). One trailing slash is tolerated and stripped.
const appUrl = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      const trimmed = v.replace(/\/$/, '');
      try {
        const u = new URL(trimmed);
        if ((u.protocol === 'http:' || u.protocol === 'https:') && u.origin === trimmed) return trimmed;
      } catch {
        /* falls through */
      }
      ctx.addIssue({ code: 'custom', message: 'APP_URL must be an http(s) origin without a path, e.g. https://app.example.com' });
      return z.NEVER;
    }),
);

const envSchema = z.object({
  MODE: z.enum(['test', 'production'], {
    errorMap: () => ({ message: "MODE must be 'test' or 'production'" }),
  }),
  DATABASE_URL: z.string().min(1),
  DB_DRIVER: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['pg', 'pglite']).default('pg')),
  DATA_DIR: z.preprocess((v) => (v === '' ? undefined : v), z.string().default('./data')),
  KEY_ENCRYPTION_SECRET: z.string().min(1),
  SESSION_SECRET: z.string().min(1),
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  APP_URL: appUrl,
  FFMPEG_PATH: optional,
  FFPROBE_PATH: optional,
  MAX_UPLOAD_BYTES: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().positive().default(2 * 1024 ** 3)),
});

export type AppConfig = {
  mode: 'test' | 'production';
  databaseUrl: string;
  dbDriver: 'pg' | 'pglite';
  dataDir: string;
  keyEncryptionSecret: string;
  googleClientId?: string;
  googleClientSecret?: string;
  sessionSecret: string;
  appUrl?: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  maxUploadBytes: number;
};

let warnedTestMode = false;
export const TEST_MODE_WARNING =
  'MODE=test: there is NO login and every visitor is an admin. Never expose this app beyond localhost or a trusted network.';

/** Logs TEST_MODE_WARNING once per process when `mode` is 'test' (web app via getConfig, worker at start). */
export function warnIfTestMode(mode: string | undefined, log: (msg: string) => void = console.warn): void {
  if (mode !== 'test' || warnedTestMode) return;
  warnedTestMode = true;
  log(TEST_MODE_WARNING);
}
/** Test helper. */
export function resetTestModeWarningForTests(): void {
  warnedTestMode = false;
}

export function getConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${msg}`);
  }
  const e = parsed.data;
  if (e.MODE === 'production' && e.SESSION_SECRET.length < 32) {
    throw new Error(
      'Invalid configuration: SESSION_SECRET must be at least 32 characters in production (generate with: openssl rand -base64 48)',
    );
  }
  if (e.MODE === 'production' && e.KEY_ENCRYPTION_SECRET.length < 32) {
    throw new Error(
      'Invalid configuration: KEY_ENCRYPTION_SECRET must be at least 32 characters in production (generate with: openssl rand -base64 48)',
    );
  }
  if (e.MODE === 'production' && (!e.GOOGLE_CLIENT_ID || !e.GOOGLE_CLIENT_SECRET)) {
    throw new Error('Invalid configuration: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required in production');
  }
  // The web app reads its config lazily on the first request; that is where the warning surfaces in
  // production builds. Skipped under vitest to keep test output clean.
  if (env === process.env && !process.env.VITEST) warnIfTestMode(e.MODE);
  return {
    mode: e.MODE,
    databaseUrl: e.DATABASE_URL,
    dbDriver: e.DB_DRIVER,
    dataDir: e.DATA_DIR,
    keyEncryptionSecret: e.KEY_ENCRYPTION_SECRET,
    googleClientId: e.GOOGLE_CLIENT_ID,
    googleClientSecret: e.GOOGLE_CLIENT_SECRET,
    sessionSecret: e.SESSION_SECRET,
    appUrl: e.APP_URL,
    ffmpegPath: e.FFMPEG_PATH,
    ffprobePath: e.FFPROBE_PATH,
    maxUploadBytes: e.MAX_UPLOAD_BYTES,
  };
}

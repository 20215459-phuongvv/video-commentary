import { z } from 'zod';
import { query } from '@/db/client';

/** Reads a JSON setting; returns `fallback` when the key is missing or null. */
export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const rows = await query<{ value: T | null }>('SELECT value FROM settings WHERE key = $1', [key]);
  const v = rows[0]?.value;
  return v === undefined || v === null ? fallback : v;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await query(
    'INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
    [key, JSON.stringify(value)],
  );
}

export const SETTING_DEFS = {
  optionCount: { schema: z.number().int().min(3).max(5), default: 3, min: 3, max: 5 },
  burnInSeconds: { schema: z.number().min(0.5).max(30), default: 3, min: 0.5, max: 30 },
  sceneThreshold: { schema: z.number().min(0.05).max(0.95), default: 0.3, min: 0.05, max: 0.95 },
  geminiModel: { schema: z.string().min(1).max(100).regex(/^[A-Za-z0-9._\-/]+$/), default: 'gemini-2.5-flash' },
  clipConcurrency: { schema: z.number().int().min(1).max(20), default: 5, min: 1, max: 20 },
} as const;

export type SettingKey = keyof typeof SETTING_DEFS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTING_DEFS)[K]['schema']>;
export const isSettingKey = (k: string): k is SettingKey => Object.prototype.hasOwnProperty.call(SETTING_DEFS, k);

/** Reads a known setting; a missing or out-of-range stored value yields the default so jobs never crash on bad data. */
export async function getValidatedSetting<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
  const def = SETTING_DEFS[key];
  const stored = await getSetting<unknown>(key, undefined);
  const parsed = def.schema.safeParse(stored);
  return (parsed.success ? parsed.data : def.default) as SettingValue<K>;
}

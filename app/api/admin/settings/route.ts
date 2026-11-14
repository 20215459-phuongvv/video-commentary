import { tx } from '@/db/client';
import { HttpError, errorResponse, readJson } from '@/lib/http';
import { requireAdmin } from '@/lib/auth/provider';
import { logActivity } from '@/lib/activity';
import { SETTING_DEFS, getValidatedSetting, isSettingKey, type SettingKey } from '@/lib/settings';

export const dynamic = 'force-dynamic';

const KEYS = Object.keys(SETTING_DEFS) as SettingKey[];

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const out: Record<string, unknown> = {};
    for (const k of KEYS) {
      const { schema: _schema, ...meta } = SETTING_DEFS[k] as { schema: unknown; default: unknown; min?: number; max?: number };
      out[k] = { value: await getValidatedSetting(k), ...meta };
    }
    return Response.json({ settings: out });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PUT(req: Request) {
  try {
    const admin = await requireAdmin(req);
    const body = await readJson(req, { lenient: true });
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Body must be an object', 'INVALID_SETTING');
    const changed: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
      if (!isSettingKey(k)) throw new HttpError(400, `Unknown setting: ${k}`, 'UNKNOWN_SETTING');
      const r = SETTING_DEFS[k].schema.safeParse(v);
      if (!r.success) throw new HttpError(400, `Invalid value for ${k}`, 'INVALID_SETTING', k);
      changed[k] = r.data;
    }
    await tx(async (q) => {
      for (const [k, v] of Object.entries(changed)) {
        await q('INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [k, JSON.stringify(v)]);
      }
    });
    if (Object.keys(changed).length) await logActivity(admin, 'admin.settings', undefined, { changed });
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

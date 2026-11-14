import { z } from 'zod';
import { query, tx } from '@/db/client';
import { HttpError, errorResponse, readJson } from '@/lib/http';
import { requireAdmin } from '@/lib/auth/provider';
import { logActivity } from '@/lib/activity';
import { defaultPrompt, getPrompt, type PromptName } from '@/lib/prompts/templates';

export const dynamic = 'force-dynamic';

const PROMPT_MIN = 20;
const PROMPT_MAX = 60000;

const Name = z.enum(['describe', 'comment']);
const Create = z.object({ name: Name, body: z.string().trim().min(PROMPT_MIN).max(PROMPT_MAX) });
const Activate = z.object({ name: Name, activate: z.number().int().min(1) });
const Restore = z.object({ name: Name, restoreDefault: z.literal(true) });

const lock = (q: typeof query, name: string) => q('SELECT pg_advisory_xact_lock(hashtext($1))', [`admin:prompt:${name}`]);

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const url = new URL(req.url);
    const name = Name.safeParse(url.searchParams.get('name'));
    if (!name.success) throw new HttpError(400, 'Invalid prompt name', 'INVALID_PROMPT');
    const versionParam = url.searchParams.get('version');
    if (versionParam !== null) {
      if (!/^\d{1,9}$/.test(versionParam)) throw new HttpError(400, 'Invalid version', 'INVALID_PROMPT');
      const [row] = await query<{ version: number; body: string; active: boolean }>(
        'SELECT version, body, active FROM prompt_templates WHERE name = $1 AND version = $2',
        [name.data, Number(versionParam)],
      );
      if (!row) throw new HttpError(404, 'Version not found', 'VERSION_NOT_FOUND');
      return Response.json({ version: row.version, active: row.active, body: row.body });
    }
    const rows = await query<{ version: number; active: boolean; length: number }>(
      'SELECT version, active, char_length(body)::int AS length FROM prompt_templates WHERE name = $1 ORDER BY version DESC',
      [name.data],
    );
    const activeVersion = rows.filter((r) => r.active).reduce<number | null>((m, r) => (m === null || r.version > m ? r.version : m), null);
    return Response.json({
      versions: rows.map((r) => ({ version: r.version, active: r.version === activeVersion, length: r.length })),
      activeVersion,
      activeBody: await getPrompt(name.data),
      fileDefaultBody: defaultPrompt(name.data),
    });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  try {
    const admin = await requireAdmin(req);
    const raw = await readJson(req, { lenient: true });
    if (raw && typeof raw === 'object' && 'activate' in raw) {
      const p = Activate.safeParse(raw);
      if (!p.success) throw new HttpError(400, 'Invalid request', 'INVALID_PROMPT');
      await tx(async (q) => {
        await lock(q, p.data.name);
        const found = await q('SELECT 1 FROM prompt_templates WHERE name = $1 AND version = $2', [p.data.name, p.data.activate]);
        if (!found.length) throw new HttpError(404, 'Version not found', 'VERSION_NOT_FOUND');
        await q('UPDATE prompt_templates SET active = (version = $2) WHERE name = $1', [p.data.name, p.data.activate]);
      });
      await logActivity(admin, 'admin.prompt', p.data.name, { name: p.data.name, version: p.data.activate, action: 'activate' });
      return Response.json({ ok: true });
    }
    if (raw && typeof raw === 'object' && 'restoreDefault' in raw) {
      const p = Restore.safeParse(raw);
      if (!p.success) throw new HttpError(400, 'Invalid request', 'INVALID_PROMPT');
      await tx(async (q) => {
        await lock(q, p.data.name);
        await q('UPDATE prompt_templates SET active = false WHERE name = $1', [p.data.name]);
      });
      await logActivity(admin, 'admin.prompt', p.data.name, { name: p.data.name, action: 'restore_default' });
      return Response.json({ ok: true });
    }
    const p = Create.safeParse(raw);
    if (!p.success) throw new HttpError(400, 'Invalid prompt body', 'INVALID_PROMPT');
    const { name, body } = p.data;
    if ((name as PromptName) === 'describe' && !body.includes('{N}')) {
      throw new HttpError(400, 'The describe prompt must contain {N}', 'MISSING_PLACEHOLDER');
    }
    const version = await tx(async (q) => {
      await lock(q, name);
      const [{ next }] = await q<{ next: number }>('SELECT COALESCE(MAX(version), 0)::int + 1 AS next FROM prompt_templates WHERE name = $1', [name]);
      await q('UPDATE prompt_templates SET active = false WHERE name = $1', [name]);
      await q('INSERT INTO prompt_templates (name, version, body, active) VALUES ($1, $2, $3, true)', [name, next, body]);
      return next;
    });
    await logActivity(admin, 'admin.prompt', name, { name, version, action: 'create', length: body.length });
    return Response.json({ version }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}

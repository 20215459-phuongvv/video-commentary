import { createHash } from 'node:crypto';
import { z } from 'zod';
import { query } from '@/db/client';
import { HttpError, errorResponse, readJson } from '@/lib/http';
import { requireAdmin } from '@/lib/auth/provider';
import { logActivity } from '@/lib/activity';
import { encryptKey } from '@/lib/gemini/crypto';

export const dynamic = 'force-dynamic';

const Body = z.object({
  label: z.string().trim().min(1).max(100),
  key: z.string().trim().min(1).max(500),
});

type KeyOut = {
  id: number;
  label: string;
  status: string;
  last4: string;
  last_error: string | null;
  cooldown_until: string | null;
};

export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const keys = await query<KeyOut>(
      'SELECT id, label, status, last4, last_error, cooldown_until FROM api_keys ORDER BY id',
    );
    return Response.json({ keys });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  try {
    const admin = await requireAdmin(req);
    const parsed = Body.safeParse(await readJson(req, { lenient: true }));
    if (!parsed.success) throw new HttpError(400, 'label and key are required', 'INVALID_KEY');
    const { label, key } = parsed.data;
    const hash = createHash('sha256').update(key).digest('hex');
    const dup = await query('SELECT 1 FROM api_keys WHERE key_hash = $1', [hash]);
    if (dup.length) throw new HttpError(409, 'This key already exists', 'KEY_EXISTS');
    let row: KeyOut;
    try {
      [row] = await query<KeyOut>(
        'INSERT INTO api_keys (label, key_ciphertext, key_hash, last4) VALUES ($1, $2, $3, $4) RETURNING id, label, status, last4, last_error, cooldown_until',
        [label, encryptKey(key), hash, key.slice(-4)],
      );
    } catch (e) {
      // Lost a race with a concurrent identical insert (unique index on key_hash).
      if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'This key already exists', 'KEY_EXISTS');
      throw e;
    }
    await logActivity(admin, 'admin.key_add', String(row.id), { label });
    return Response.json({ key: row }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}

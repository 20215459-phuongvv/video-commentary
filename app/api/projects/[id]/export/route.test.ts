import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { GET } from './route';

beforeAll(async () => { await createTestDb(); });
afterAll(async () => { await closeDb(); });
beforeEach(async () => {
  await resetDb();
  Object.assign(process.env, { MODE: 'test', SESSION_SECRET: 'test-secret-0123456789-0123456789-abcdef', KEY_ENCRYPTION_SECRET: 'k'.repeat(32), DATABASE_URL: 'postgres://unused' });
});

async function seed(title = 't', selected: number[] = [1, 2]) {
  const { upsertUser } = await import('@/lib/auth/provider');
  const u = await upsertUser('test-admin@local', 'admin', 'U');
  const [p] = await query<{ id: number }>('INSERT INTO projects (owner_id, title, mode) VALUES ($1,$2,\'raw\') RETURNING id', [u.id, title]);
  const id = Number(p.id);
  for (let idx = 1; idx <= 7; idx++) {
    const [s] = await query<{ id: number }>('INSERT INTO segments (project_id, idx, start_sec, end_sec, description) VALUES ($1,$2,$3,$4,$5) RETURNING id', [id, idx, idx * 10, idx * 10 + 5, `d${idx}`]);
    if (idx <= 7 && ![3, 7].includes(idx) || selected.includes(idx))
      await query("INSERT INTO comment_options (segment_id, option_no, selected, text_vi, text_es, text_pt) VALUES ($1,1,true,'SECRET-vi','es','pt')", [s.id]);
  }
  return id;
}
const get = (id: number | string, qs = '') => GET(new Request(`http://x/api/projects/${id}/export${qs}`), { params: { id: String(id) } });

describe('GET /api/projects/:id/export', () => {
  it('export returns 409 naming segments 3 and 7 when they have no selection', async () => {
    const id = await seed('t', []);
    const res = await get(id);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'INCOMPLETE', missing: [3, 7] });
  });
  it('409 NO_SEGMENTS when the project has none', async () => {
    const { upsertUser } = await import('@/lib/auth/provider');
    const u = await upsertUser('test-admin@local', 'admin', 'U');
    const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode) VALUES ($1,'t','raw') RETURNING id", [u.id]);
    const res = await get(Number(p.id));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('NO_SEGMENTS');
  });
  it('404 unknown project, 403 non-owner', async () => {
    const id = await seed();
    expect((await get(99999)).status).toBe(404);
    Object.assign(process.env, { MODE: 'production', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
    await query("INSERT INTO allowed_emails (email, role, added_by) VALUES ('other@x','user','t')");
    await query("INSERT INTO users (email, name, role) VALUES ('other@x','other','user')");
    const { SESSION_COOKIE, signSession } = await import('@/lib/auth/session');
    const cookie = `${SESSION_COOKIE}=${await signSession('other@x')}`;
    const res = await GET(new Request(`http://x/api/projects/${id}/export`, { headers: { cookie } }), { params: { id: String(id) } });
    expect(res.status).toBe(403);
  });
  it('200 returns xlsx with safe headers for a hostile title and logs no texts', async () => {
    const id = await seed('../a"b\\c/Báo cáo\r\nđ', []);
    // give 3 and 7 selections
    for (const idx of [3, 7]) {
      const [s] = await query<{ id: number }>('SELECT id FROM segments WHERE project_id=$1 AND idx=$2', [id, idx]);
      await query("INSERT INTO comment_options (segment_id, option_no, selected, text_vi, text_es, text_pt) VALUES ($1,1,true,'SECRET-vi','es','pt')", [s.id]);
    }
    const res = await get(id);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const cd = res.headers.get('content-disposition')!;
    expect(cd).toMatch(/^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''[A-Za-z0-9%._-]+$/);
    expect(decodeURIComponent(cd.split("filename*=UTF-8''")[1])).toBe('abcBáo cáođ.xlsx');
    expect(cd).toContain('filename="abcBao caod.xlsx"');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ArrayBuffer);
    expect(wb.worksheets[0].rowCount).toBe(8);
    const logs = await query<{ action: string; detail: unknown }>("SELECT action, detail FROM activity_logs WHERE action = 'project.export'");
    expect(logs).toHaveLength(1);
    expect(logs[0].detail).toEqual({ segments: 7, warnings: 0 });
    expect(JSON.stringify(logs)).not.toContain('SECRET');
  });
  it('check=1 returns {ready, missing, warnings} and no file', async () => {
    const id = await seed('t', []);
    const res = await get(id, '?check=1');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/json/);
    expect(await res.json()).toEqual({ ready: false, missing: [3, 7], warnings: [] });
  });
});

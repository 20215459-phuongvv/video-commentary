import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { POST as createProject } from '@/app/api/projects/route';
import { PUT as putChunk, GET as getUpload } from '@/app/api/projects/[id]/upload/route';
import { GET as getVideo } from '@/app/api/projects/[id]/video/route';
import { CHUNK_SIZE } from '@/lib/upload-constants';
import { SESSION_COOKIE, signSession } from '@/lib/auth/session';

let dataDir: string;
beforeAll(async () => {
  await createTestDb();
  dataDir = mkdtempSync(path.join(tmpdir(), 'storage-test-'));
});
afterAll(async () => {
  await closeDb();
  rmSync(dataDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetDb();
  for (const n of readdirSync(dataDir)) rmSync(path.join(dataDir, n), { recursive: true, force: true });
  process.env.MODE = 'test';
  process.env.SESSION_SECRET = 'test-secret-0123456789-0123456789-abcdef';
  process.env.KEY_ENCRYPTION_SECRET = 'k'.repeat(32);
  process.env.DATABASE_URL = 'postgres://unused';
  process.env.DATA_DIR = dataDir;
  delete process.env.MAX_UPLOAD_BYTES;
});

const mk = async (title = 'Phim') => {
  const res = await createProject(
    new Request('http://x/api/projects', { method: 'POST', body: JSON.stringify({ title, mode: 'raw' }), headers: { 'content-type': 'application/json' } }),
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { id: number }).id;
};
const chunk = (id: number | string, index: number, total: number, size: number, data: Buffer, ext = 'mp4') =>
  putChunk(new Request(`http://x/api/projects/${id}/upload?index=${index}&total=${total}&size=${size}&ext=${ext}`, { method: 'PUT', body: new Uint8Array(data), headers: { 'x-requested-with': 'fetch' } }), {
    params: { id: String(id) },
  });
const video = (id: number | string, headers: Record<string, string> = {}, kind = 'source') =>
  getVideo(new Request(`http://x/api/projects/${id}/video?kind=${kind}`, { headers }), { params: { id: String(id) } });

const parts = [Buffer.alloc(CHUNK_SIZE, 'A'), Buffer.alloc(CHUNK_SIZE, 'B'), Buffer.from('CC')];
const whole = Buffer.concat(parts);
const same = (a: Buffer, b: Buffer) => expect(a.equals(b)).toBe(true);

async function uploadAll(id: number) {
  for (let i = 0; i < parts.length; i++) {
    const r = await chunk(id, i, parts.length, whole.length, parts[i]);
    expect(r.status).toBe(200);
  }
}

describe('chunked upload', () => {
  it('assembles chunks in order and verifies total size', async () => {
    const id = await mk();
    // send out of order
    for (const i of [2, 0, 1]) expect((await chunk(id, i, 3, whole.length, parts[i])).status).toBe(200);
    same(readFileSync(path.join(dataDir, String(id), 'source.mp4')), whole);
    expect(existsSync(path.join(dataDir, String(id), 'chunks'))).toBe(false);
    const [p] = await query<any>('SELECT status, source_path FROM projects WHERE id = $1', [id]);
    expect(p.status).toBe('processing');
    expect(p.source_path).toBeTruthy();
    const jobs = await query<any>("SELECT type FROM jobs WHERE project_id = $1", [id]);
    expect(jobs.map((j) => j.type)).toEqual(['proxy']);
    const logs = await query<any>("SELECT action FROM activity_logs ORDER BY id");
    expect(logs.map((l) => l.action)).toEqual(['project.create', 'project.upload_complete']);
  });

  it('rejects an out-of-range chunk index', async () => {
    const id = await mk();
    expect((await chunk(id, 3, 3, whole.length, Buffer.from('x'))).status).toBe(400);
    expect((await chunk(id, -1, 3, whole.length, Buffer.from('x'))).status).toBe(400);
    expect((await chunk(id, 0, 0, whole.length, Buffer.from('x'))).status).toBe(400);
    expect((await chunk(id, 'abc' as any, 3, whole.length, Buffer.from('x'))).status).toBe(400);
  });

  it('re-sending a chunk is idempotent so a resumed upload works', async () => {
    const id = await mk();
    expect((await chunk(id, 0, 3, whole.length, parts[0])).status).toBe(200);
    const again = await chunk(id, 0, 3, whole.length, parts[0]);
    expect(await again.json()).toEqual({ received: 1, total: 3 });
    const st = await getUpload(new Request('http://x'), { params: { id: String(id) } });
    expect(await st.json()).toEqual({ received: [0], total: 3 });
    await chunk(id, 1, 3, whole.length, parts[1]);
    await chunk(id, 2, 3, whole.length, parts[2]);
    same(readFileSync(path.join(dataDir, String(id), 'source.mp4')), whole);
  });

  it('rejects non-whitelisted extensions, non-numeric ids and oversized declarations', async () => {
    const id = await mk();
    expect((await chunk(id, 0, 1, 1, Buffer.from('x'), 'exe')).status).toBe(400);
    expect((await chunk(id, 0, 1, 1, Buffer.from('x'), '../x')).status).toBe(400);
    expect((await chunk('../etc', 0, 1, 1, Buffer.from('x'))).status).toBe(404);
    process.env.MAX_UPLOAD_BYTES = '100';
    const big = await chunk(id, 0, 1, 101, Buffer.from('x'));
    expect(big.status).toBe(413);
    expect(await big.json()).toMatchObject({ code: 'FILE_TOO_LARGE' });
    process.env.MAX_UPLOAD_BYTES = '1000';
    expect((await chunk(id, 0, 1, 1001, Buffer.from('x'))).status).toBe(413);
    expect(readdirSync(dataDir)).not.toContain('..');
  });

  it('rejects a call whose total/size/ext disagree with the first call (409)', async () => {
    const id = await mk();
    await chunk(id, 0, 3, whole.length, parts[0]);
    expect((await chunk(id, 1, 3, whole.length + CHUNK_SIZE, parts[1])).status).toBe(400);
    const differ = await chunk(id, 1, 3, whole.length - 1, parts[1]);
    expect(differ.status).toBe(409);
    expect(await differ.json()).toMatchObject({ code: 'UPLOAD_MISMATCH' });
    expect((await chunk(id, 1, 3, whole.length, parts[1], 'mov')).status).toBe(409);
  });

  it('rejects a total inconsistent with the declared size', async () => {
    const id = await mk();
    expect((await chunk(id, 0, 100000, 1, Buffer.from('x'))).status).toBe(400);
    expect((await chunk(id, 0, 2, 5, Buffer.from('x'))).status).toBe(400);
  });

  it('rejects a chunk longer than expected while streaming and removes its temp file', async () => {
    const id = await mk();
    const r = await chunk(id, 0, 3, whole.length, Buffer.alloc(CHUNK_SIZE + 1, 'A'));
    expect(r.status).toBe(422);
    expect(readdirSync(path.join(dataDir, String(id), 'chunks'))).toEqual([]);
  });

  it('rejects a wrong-length last chunk and a short middle chunk', async () => {
    const id = await mk();
    expect((await chunk(id, 2, 3, whole.length, Buffer.from('CCC'))).status).toBe(422);
    expect((await chunk(id, 1, 3, whole.length, Buffer.alloc(10))).status).toBe(422);
    expect(readdirSync(path.join(dataDir, String(id), 'chunks'))).toEqual([]);
  });

  it('returns 422 in assemble when stored chunk sizes do not add up, keeping chunks', async () => {
    const id = await mk();
    await chunk(id, 0, 3, whole.length, parts[0]);
    await chunk(id, 1, 3, whole.length, parts[1]);
    writeFileSync(path.join(dataDir, String(id), 'chunks', '0'), 'tampered');
    expect((await chunk(id, 2, 3, whole.length, parts[2])).status).toBe(422);
    expect(readdirSync(path.join(dataDir, String(id), 'chunks')).sort()).toEqual(['0', '1', '2']);
    expect((await query<any>('SELECT status FROM projects WHERE id = $1', [id]))[0].status).toBe('uploading');
  });

  it('returns 500 and reverts to uploading when assembly cannot write, keeping chunks', async () => {
    const id = await mk();
    await chunk(id, 0, 3, whole.length, parts[0]);
    await chunk(id, 1, 3, whole.length, parts[1]);
    mkdirSync(path.join(dataDir, String(id), 'source.mp4.tmp')); // destination cannot be opened as a file
    const r = await chunk(id, 2, 3, whole.length, parts[2]);
    expect(r.status).toBe(500);
    expect(JSON.stringify(await r.json())).not.toContain(dataDir);
    expect((await query<any>('SELECT status FROM projects WHERE id = $1', [id]))[0].status).toBe('uploading');
    expect(readdirSync(path.join(dataDir, String(id), 'chunks')).sort()).toEqual(['0', '1', '2']);
    rmSync(path.join(dataDir, String(id), 'source.mp4.tmp'), { recursive: true });
    expect((await chunk(id, 2, 3, whole.length, parts[2])).status).toBe(200);
    same(readFileSync(path.join(dataDir, String(id), 'source.mp4')), whole);
  });

  it('assembles exactly once when the final chunk is sent twice at the same time', async () => {
    const id = await mk();
    await chunk(id, 0, 3, whole.length, parts[0]);
    await chunk(id, 1, 3, whole.length, parts[1]);
    const rs = await Promise.all([chunk(id, 2, 3, whole.length, parts[2]), chunk(id, 2, 3, whole.length, parts[2])]);
    expect(rs.every((r) => r.status === 200)).toBe(true);
    const jobs = await query<any>('SELECT id FROM jobs WHERE project_id = $1', [id]);
    expect(jobs).toHaveLength(1);
    same(readFileSync(path.join(dataDir, String(id), 'source.mp4')), whole);
  });
});

describe('GET video', () => {
  it('Range request returns 206 with the right bytes', async () => {
    const id = await mk();
    await uploadAll(id);
    const res = await video(id, { range: 'bytes=2-5' });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 2-5/${whole.length}`);
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    same(Buffer.from(await res.arrayBuffer()), whole.subarray(2, 6));
    const suffix = await video(id, { range: 'bytes=-3' });
    same(Buffer.from(await suffix.arrayBuffer()), whole.subarray(whole.length - 3));
    const open = await video(id, { range: 'bytes=8-' });
    same(Buffer.from(await open.arrayBuffer()), whole.subarray(8));
    const full = await video(id);
    expect(full.status).toBe(200);
    same(Buffer.from(await full.arrayBuffer()), whole);
  });

  it('returns 416 for an invalid range and 404 for a missing file', async () => {
    const id = await mk();
    expect((await video(id)).status).toBe(404);
    await uploadAll(id);
    for (const r of [`bytes=${whole.length}-${whole.length + 5}`, 'bytes=5-2', 'bytes=0-1,3-4', 'items=0-1', 'bytes=-0']) {
      const res = await video(id, { range: r });
      expect(res.status).toBe(416);
      expect(res.headers.get('content-range')).toBe(`bytes */${whole.length}`);
    }
    expect((await video(id, {}, 'proxy')).status).toBe(404);
    expect((await video(id, {}, 'bogus')).status).toBe(400);
  });

  it('other users cannot read a project\'s video', async () => {
    const id = await mk();
    await uploadAll(id);
    process.env.MODE = 'production';
    process.env.GOOGLE_CLIENT_ID = 'id';
    process.env.GOOGLE_CLIENT_SECRET = 'secret';
    await query("INSERT INTO allowed_emails (email, role, added_by) VALUES ('other@x','user','t')");
    await query("INSERT INTO users (email, name, role) VALUES ('other@x','other','user')");
    const cookie = `${SESSION_COOKIE}=${await signSession('other@x')}`;
    const res = await getVideo(new Request(`http://x/api/projects/${id}/video?kind=source`, { headers: { cookie } }), { params: { id: String(id) } });
    expect([403, 404]).toContain(res.status);
    const up = await putChunk(new Request(`http://x/api/projects/${id}/upload?index=0&total=3&size=10&ext=mp4`, { method: 'PUT', body: 'x', headers: { cookie, 'x-requested-with': 'fetch' } }), {
      params: { id: String(id) },
    });
    expect([403, 404]).toContain(up.status);
  });
});

describe('upload CSRF guard', () => {
  it('an upload chunk without X-Requested-With: fetch or application/octet-stream is 415', async () => {
    const id = await mk();
    const res = await putChunk(
      new Request(`http://x/api/projects/${id}/upload?index=0&total=1&size=3&ext=mp4`, { method: 'PUT', body: 'abc', headers: { 'content-type': 'text/plain' } }),
      { params: { id: String(id) } },
    );
    expect(res.status).toBe(415);
    expect(await res.json()).toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
  });
  it('application/octet-stream is accepted', async () => {
    const id = await mk();
    const res = await putChunk(
      new Request(`http://x/api/projects/${id}/upload?index=0&total=1&size=3&ext=mp4`, { method: 'PUT', body: 'abc', headers: { 'content-type': 'application/octet-stream' } }),
      { params: { id: String(id) } },
    );
    expect(res.status).toBe(200);
  });
});

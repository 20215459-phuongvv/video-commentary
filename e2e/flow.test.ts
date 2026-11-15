/**
 * End-to-end flow on pglite with a fake Gemini transport and real ffmpeg on a tiny generated video.
 * NOT covered here: real Postgres, real Gemini calls, a real browser, production Google login.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { closeDb, createTestDb, resetDb } from '@/db/testing';
import { query } from '@/db/client';
import { ffmpegBin, ffprobeBin } from '@/lib/ffmpeg/binaries';
import { CHUNK_SIZE } from '@/lib/upload-constants';
import { clearHandlers, registerHandler } from '@/lib/jobs/queue';
import { processOne } from '@/lib/jobs/worker';
import { createDescribeHandler } from '@/lib/jobs/handlers/describe';
import { createCommentHandler } from '@/lib/jobs/handlers/comment';
import { setSetting } from '@/lib/settings';
import { HEADERS, SHEET_NAME } from '@/lib/export/excel';
import { formatRange } from '@/lib/format/time';
import type { GeminiPool } from '@/lib/gemini/pool';
import * as projectsRoute from '@/app/api/projects/route';
import * as uploadRoute from '@/app/api/projects/[id]/upload/route';
import * as segmentsRoute from '@/app/api/projects/[id]/segments/route';
import * as describeRoute from '@/app/api/projects/[id]/describe/route';
import * as commentRoute from '@/app/api/projects/[id]/comment/route';
import * as optionsRoute from '@/app/api/projects/[id]/options/route';
import * as optionRoute from '@/app/api/projects/[id]/options/[optionId]/route';
import * as exportRoute from '@/app/api/projects/[id]/export/route';
import * as renderRoute from '@/app/api/projects/[id]/render/route';

let tmp: string;
let video: string;
const BASE = 'http://localhost';

/** Three 3 s clips (black, white, black) with a sine audio track: ~9 s, cuts at 3 s and 6 s. */
function genFixture(out: string) {
  const v = (c: string) => ['-f', 'lavfi', '-i', `color=c=${c}:size=160x120:rate=10:duration=3`];
  const a = () => ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3'];
  const args = [
    '-y', ...v('black'), ...v('white'), ...v('black'), ...a(), ...a(), ...a(),
    '-filter_complex', '[0:v][3:a][1:v][4:a][2:v][5:a]concat=n=3:v=1:a=1[v][a]',
    '-map', '[v]', '-map', '[a]', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', out,
  ];
  const r = spawnSync(ffmpegBin(), args);
  if (r.status !== 0) throw new Error(String(r.stderr));
}

const req = (method: string, p: string, body?: unknown) =>
  new Request(`${BASE}${p}`, { method, ...(method !== 'GET' ? { headers: { 'content-type': 'application/json' } } : {}), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const ctx = <E extends object = Record<never, never>>(id: number, extra?: E) => ({ params: { id: String(id), ...extra } as { id: string } & E });

/** Fake Gemini transport: returns descriptions / K=3 options for exactly the segments the request names. */
const fakePool = (): { pool: Pick<GeminiPool, 'generate'>; calls: string[] } => {
  const calls: string[] = [];
  const generate = async (args: { parts: { text?: string }[] }) => {
    const texts = args.parts.map((p) => p.text ?? '').join('\n');
    let text: string;
    if (texts.includes('Danh sách tình huống')) {
      const idxs = [...texts.matchAll(/^(\d+): /gm)].map((m) => Number(m[1]));
      const uniq = [...new Set(idxs)].filter((i) => texts.split('\n').some((l) => l.startsWith(`${i}: `) && l.includes('(')));
      calls.push(`comment:${uniq.join(',')}`);
      text = JSON.stringify({
        items: uniq.map((idx) => ({
          idx,
          options: [1, 2, 3].map((o) => ({
            reasoning: 'tương phản',
            anchors: { vi: `neo${idx}v${o}`, es: `ancla${idx}e${o}`, pt: `ancora${idx}p${o}` },
            text: {
              vi: `Cảnh ${idx} có neo${idx}v${o} rất lạ`,
              es: `La escena ${idx} tiene ancla${idx}e${o} rara`,
              pt: `A cena ${idx} tem ancora${idx}p${o} estranha`,
            },
          })),
        })),
      });
    } else {
      const n = [...texts.matchAll(/^Đoạn (\d+): /gm)].length;
      calls.push(`describe:${n}`);
      text = JSON.stringify({ descriptions: Array.from({ length: n }, (_, i) => ({ idx: i + 1, text: `Mô tả cảnh số ${i + 1}.` })) });
    }
    return { text, inputTokens: 1, outputTokens: 1, apiKeyId: 1 };
  };
  return { pool: { generate } as unknown as Pick<GeminiPool, 'generate'>, calls };
};

async function runJobs(): Promise<void> {
  while (await processOne({ heartbeatMs: 60_000 })) {
    /* drain */
  }
}
const lastJob = async (type: string) => (await query<{ status: string; error: string | null }>('SELECT status, error FROM jobs WHERE type = $1 ORDER BY id DESC LIMIT 1', [type]))[0];

async function createRaw(title = 'E2E video'): Promise<number> {
  const res = await projectsRoute.POST(req('POST', '/api/projects', { title, mode: 'raw' }));
  expect(res.status).toBe(200);
  return (await res.json()).id;
}

/** Chunked upload using the server's CHUNK_SIZE; a file smaller than one chunk is the single-chunk case. */
async function upload(id: number, file: string) {
  const buf = readFileSync(file);
  const total = Math.ceil(buf.length / CHUNK_SIZE);
  let last: { received: number; total: number } | undefined;
  for (let i = 0; i < total; i++) {
    const chunk = buf.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    const res = await uploadRoute.PUT(
      new Request(`${BASE}/api/projects/${id}/upload?index=${i}&total=${total}&size=${buf.length}&ext=mp4`, { method: 'PUT', body: chunk, headers: { 'x-requested-with': 'fetch' } }),
      ctx(id),
    );
    expect(res.status).toBe(200);
    last = await res.json();
  }
  expect(last).toEqual({ received: total, total });
  return total;
}

function bottomRight(file: string, t: number): Buffer {
  const r = spawnSync(ffmpegBin(), ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'crop=iw/3:ih/3:iw*2/3:ih*2/3,format=gray', '-f', 'rawvideo', '-']);
  if (r.status !== 0 || r.stdout.length === 0) throw new Error(`frame extract failed at ${t}: ${r.stderr}`);
  return r.stdout;
}

beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'vc-e2e-'));
  process.env.MODE = 'test';
  process.env.DATABASE_URL = 'postgres://unused';
  process.env.SESSION_SECRET = 's';
  process.env.KEY_ENCRYPTION_SECRET = 'k';
  process.env.DATA_DIR = path.join(tmp, 'data');
  await createTestDb();
  video = path.join(tmp, 'fixture.mp4');
  genFixture(video);
}, 120_000);
afterAll(async () => {
  await closeDb();
  rmSync(tmp, { recursive: true, force: true });
});

describe('end-to-end: raw project to Excel and burned video', () => {
  it('runs the whole flow', { timeout: 240_000 }, async () => {
    await resetDb();
    clearHandlers();
    await import('@/lib/jobs/handlers'); // registers proxy, detect_cuts, burn_in (module cache: only the first time)
    const { pool, calls } = fakePool();
    registerHandler('describe', createDescribeHandler({ getPool: () => pool }));
    registerHandler('comment', createCommentHandler({ getPool: () => pool }));
    await setSetting('burnInSeconds', 1);

    // 1. create + chunked upload (assembly enqueues the proxy job)
    const id = await createRaw();
    await upload(id, video);
    expect((await query<{ status: string }>('SELECT status FROM projects WHERE id = $1', [id]))[0].status).toBe('processing');

    // 2. proxy then detect_cuts through the worker path
    expect(await processOne({ heartbeatMs: 60_000 })).toBe(true);
    expect(await lastJob('proxy')).toEqual({ status: 'done', error: null });
    const [proj] = await query<{ status: string; proxy_path: string; duration_sec: number }>('SELECT status, proxy_path, duration_sec FROM projects WHERE id = $1', [id]);
    expect(proj.status).toBe('ready_for_cuts');
    expect(existsSync(proj.proxy_path)).toBe(true);
    expect(Number(proj.duration_sec)).toBeGreaterThan(8.5);
    // the proxy handler queues detect_cuts itself
    expect(await processOne({ heartbeatMs: 60_000 })).toBe(true);
    expect(await lastJob('detect_cuts')).toEqual({ status: 'done', error: null });
    let segs = (await (await segmentsRoute.GET(req('GET', `/api/projects/${id}/segments`), ctx(id))).json()).segments;
    expect(segs).toHaveLength(3);
    expect(Math.abs(segs[1].startSec - 3)).toBeLessThan(0.3);
    expect(Math.abs(segs[2].startSec - 6)).toBeLessThan(0.3);

    // 3. merge segments 1+2 (with expect), then move the new segment 2's start
    const put = (body: unknown) => segmentsRoute.PUT(req('PUT', `/api/projects/${id}/segments`, body), ctx(id));
    let res = await put({ op: 'merge', idx: 1, expect: { startSec: segs[0].startSec, endSec: segs[0].endSec } });
    expect(res.status).toBe(200);
    segs = (await res.json()).segments;
    expect(segs).toHaveLength(2);
    const s2 = segs[1];
    res = await put({ op: 'setStart', idx: 2, startSec: s2.startSec + 0.5, expect: { startSec: s2.startSec, endSec: s2.endSec } });
    expect(res.status).toBe(200);
    segs = (await res.json()).segments;
    expect(segs).toHaveLength(2);
    expect(segs[0].endSec).toBeCloseTo(segs[1].startSec, 5);
    // a stale expect is rejected
    expect((await put({ op: 'merge', idx: 1, expect: { startSec: 0, endSec: 0.1 } })).status).toBe(409);

    // 4. describe
    res = await describeRoute.POST(req('POST', `/api/projects/${id}/describe`), ctx(id));
    expect(res.status).toBe(200);
    await runJobs();
    expect(await lastJob('describe')).toEqual({ status: 'done', error: null });
    segs = (await (await segmentsRoute.GET(req('GET', `/api/projects/${id}/segments`), ctx(id))).json()).segments;
    expect(segs.map((s: { description: string }) => s.description)).toEqual(['Mô tả cảnh số 1.', 'Mô tả cảnh số 2.']);
    expect((await query<{ status: string }>('SELECT status FROM projects WHERE id = $1', [id]))[0].status).toBe('described');

    // 5. comment
    res = await commentRoute.POST(req('POST', `/api/projects/${id}/comment`), ctx(id));
    expect(res.status).toBe(200);
    await runJobs();
    expect(await lastJob('comment')).toEqual({ status: 'done', error: null });
    expect(calls).toEqual(['describe:2', 'comment:1,2']);
    expect((await query<{ status: string }>('SELECT status FROM projects WHERE id = $1', [id]))[0].status).toBe('commented');
    const opts = (await (await optionsRoute.GET(req('GET', `/api/projects/${id}/options`), ctx(id))).json()) as {
      segments: { idx: number; options: { id: number; optionNo: number; texts: { vi: string; es: string; pt: string }; problems: string[] }[] }[];
    };
    expect(opts.segments).toHaveLength(2);
    for (const s of opts.segments) {
      expect(s.options).toHaveLength(3);
      expect(s.options.every((o) => o.problems.length === 0)).toBe(true);
    }

    // 6. export before selecting anything is incomplete (naming the segments)
    res = await exportRoute.GET(req('GET', `/api/projects/${id}/export`), ctx(id));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'INCOMPLETE', missing: [1, 2] });

    // 7. select one option per segment (segment 1 -> option 2, segment 2 -> option 3); export after the first is still incomplete
    const picks = [2, 3];
    const chosen: { vi: string; es: string; pt: string }[] = [];
    for (let i = 0; i < 2; i++) {
      const o = opts.segments.find((s) => s.idx === i + 1)!.options.find((x) => x.optionNo === picks[i])!;
      res = await optionRoute.PUT(req('PUT', `/api/projects/${id}/options/${o.id}`, { select: true }), ctx(id, { optionId: String(o.id) }));
      expect(res.status).toBe(200);
      chosen.push(o.texts);
      if (i === 0) {
        const r2 = await exportRoute.GET(req('GET', `/api/projects/${id}/export`), ctx(id));
        expect(r2.status).toBe(409);
        expect(await r2.json()).toMatchObject({ code: 'INCOMPLETE', missing: [2] });
      }
    }

    // 8. export and re-read the workbook
    res = await exportRoute.GET(req('GET', `/api/projects/${id}/export`), ctx(id));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('spreadsheetml');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as never);
    const ws = wb.getWorksheet(SHEET_NAME)!;
    const rows = ws.getSheetValues().slice(1).map((r) => (r as unknown[]).slice(1));
    expect(rows[0]).toEqual(HEADERS);
    expect(rows).toHaveLength(3);
    for (let i = 0; i < 2; i++) {
      const range = formatRange(segs[i].startSec, segs[i].endSec);
      expect(range).toMatch(/^\d\d:\d\d\.\d–\d\d:\d\d\.\d$/);
      expect(rows[i + 1]).toEqual([range, `Mô tả cảnh số ${i + 1}.`, chosen[i].vi, chosen[i].es, chosen[i].pt]);
    }

    // 9. render the numbers into the video
    res = await renderRoute.POST(req('POST', `/api/projects/${id}/render`), ctx(id));
    expect(res.status).toBe(200);
    await runJobs();
    expect(await lastJob('burn_in')).toEqual({ status: 'done', error: null });
    const numbered = path.join(process.env.DATA_DIR!, String(id), 'numbered.mp4');
    expect(existsSync(numbered)).toBe(true);
    const probe = JSON.parse(spawnSync(ffprobeBin(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', numbered]).stdout.toString());
    const { width, height } = probe.streams[0];
    expect(width % 2).toBe(0);
    expect(height % 2).toBe(0);
    // the number is shown for the first second of each segment (burnInSeconds = 1) in the bottom-right
    const t1 = segs[0].startSec;
    const t2 = segs[1].startSec;
    expect(bottomRight(numbered, t1 + 0.2).equals(bottomRight(numbered, t1 + 2.4))).toBe(false);
    expect(bottomRight(numbered, t2 + 0.2).equals(bottomRight(numbered, t2 + 2.0))).toBe(false);

    // 10. activity log: expected actions in order, and no comment text anywhere
    const log = await query<{ action: string; target: string | null; detail: unknown }>('SELECT action, target, detail FROM activity_logs ORDER BY id');
    const actions = log.map((l) => l.action);
    const expected = [
      'project.create', 'project.upload_complete', 'project.detect_cuts', 'segments.merge', 'segments.set_start',
      'project.describe_requested', 'project.describe', 'project.comment_requested', 'project.comment',
      'options.select', 'options.select', 'project.export', 'project.burn_in_requested', 'project.burn_in',
    ];
    let pos = -1;
    for (const a of expected) {
      const at = actions.indexOf(a, pos + 1);
      expect(at, `${a} in ${actions.join(', ')}`).toBeGreaterThan(pos);
      pos = at;
    }
    const blob = JSON.stringify(log);
    for (const c of chosen) for (const t of [c.vi, c.es, c.pt]) expect(blob).not.toContain(t);
    for (const s of opts.segments) for (const o of s.options) expect(blob).not.toContain(o.texts.vi);
  });

  it('export of a project without segments is 409 NO_SEGMENTS', async () => {
    await resetDb();
    const id = await createRaw('empty');
    const res = await exportRoute.GET(req('GET', `/api/projects/${id}/export`), ctx(id));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'NO_SEGMENTS' });
  });
});

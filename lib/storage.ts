import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { CHUNK_SIZE } from '@/lib/upload-constants';
import { query } from '@/db/client';
import { getConfig } from '@/lib/config';
import { HttpError } from '@/lib/http';
import { logActivity } from '@/lib/activity';
import { enqueue } from '@/lib/jobs/queue';
import type { SessionUser } from '@/lib/auth/types';

export const ALLOWED_EXTS = ['mp4', 'mov', 'mkv', 'webm'] as const;
export const MAX_CHUNK_BYTES = CHUNK_SIZE;

export type ProjectRow = { id: number; owner_id: number; title: string; mode: 'numbered' | 'raw'; status: string };
type UploadMeta = { total: number; size: number; ext: string };

/** Parse a path id. Non-numeric ids are a 404 so nothing user-supplied reaches the filesystem. */
export function parseProjectId(raw: string): number {
  if (!/^\d{1,15}$/.test(raw)) throw new HttpError(404, 'Not found');
  return Number(raw);
}

/** All project files live under DATA_DIR/<numeric id>/. */
export function projectDir(id: number): string {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('invalid project id');
  return path.join(path.resolve(getConfig().dataDir), String(id));
}

/** Loads the project, or throws 404 (missing) / 403 (not the owner and not admin). */
export async function assertOwnerOrAdmin(user: SessionUser, projectId: number): Promise<ProjectRow> {
  const rows = await query<ProjectRow>('SELECT id, owner_id, title, mode, status FROM projects WHERE id = $1', [projectId]);
  if (!rows.length) throw new HttpError(404, 'Project not found');
  const p = { ...rows[0], id: Number(rows[0].id), owner_id: Number(rows[0].owner_id) };
  if (user.role !== 'admin' && p.owner_id !== user.id) throw new HttpError(403, 'Forbidden');
  return p;
}

export async function createProject(user: SessionUser, title: string, mode: 'numbered' | 'raw'): Promise<number> {
  const rows = await query<{ id: number | string }>('INSERT INTO projects (owner_id, title, mode) VALUES ($1, $2, $3) RETURNING id', [user.id, title, mode]);
  const id = Number(rows[0].id);
  await logActivity(user, 'project.create', String(id), { title, mode });
  return id;
}

const exists = (p: string) => stat(p).then(() => true, () => false);

async function readMeta(dir: string): Promise<UploadMeta | null> {
  try {
    return JSON.parse(await readFile(path.join(dir, 'upload.json'), 'utf8')) as UploadMeta;
  } catch {
    return null;
  }
}

async function receivedChunks(dir: string): Promise<number[]> {
  try {
    return (await readdir(path.join(dir, 'chunks'))).filter((n) => /^\d+$/.test(n)).map(Number).sort((a, b) => a - b);
  } catch {
    return [];
  }
}

/** Upload state for resume: which chunk indexes the server already has. */
export async function uploadStatus(projectId: number): Promise<{ received: number[]; total?: number }> {
  const dir = projectDir(projectId);
  const meta = await readMeta(dir);
  return { received: await receivedChunks(dir), ...(meta ? { total: meta.total } : {}) };
}

const intParam = (v: string | null, name: string): number => {
  if (v === null || !/^\d{1,15}$/.test(v)) throw new HttpError(400, `Invalid ${name}`);
  return Number(v);
};

export type ChunkParams = { index: string | null; total: string | null; size: string | null; ext: string | null };

/** Store one chunk; assemble when complete. Returns { received, total }. */
export async function storeChunk(
  user: SessionUser,
  project: ProjectRow,
  params: ChunkParams,
  body: ReadableStream<Uint8Array> | null,
): Promise<{ received: number; total: number }> {
  const index = intParam(params.index, 'index');
  const total = intParam(params.total, 'total');
  const size = intParam(params.size, 'size');
  const ext = (params.ext ?? '').toLowerCase();
  if (!(ALLOWED_EXTS as readonly string[]).includes(ext)) throw new HttpError(400, 'Unsupported file type', 'UNSUPPORTED_FILE_TYPE');
  if (size < 1) throw new HttpError(400, 'Invalid size', 'INVALID_UPLOAD');
  if (size > getConfig().maxUploadBytes) throw new HttpError(413, 'File too large', 'FILE_TOO_LARGE');
  if (total < 1 || index >= total) throw new HttpError(400, 'Chunk index out of range', 'INVALID_UPLOAD');
  if (total !== Math.ceil(size / CHUNK_SIZE)) throw new HttpError(400, 'Chunk count does not match the declared size', 'INVALID_UPLOAD');
  const expected = index < total - 1 ? CHUNK_SIZE : size - CHUNK_SIZE * (total - 1);
  if (!body) throw new HttpError(400, 'Empty chunk', 'INVALID_UPLOAD');
  if (!['created', 'uploading'].includes(project.status)) throw new HttpError(409, 'Upload already completed', 'UPLOAD_COMPLETED');

  const dir = projectDir(project.id);
  const chunksDir = path.join(dir, 'chunks');
  await mkdir(chunksDir, { recursive: true });

  // The first call fixes total/size/ext; later calls must agree.
  const meta: UploadMeta = { total, size, ext };
  try {
    await writeFile(path.join(dir, 'upload.json'), JSON.stringify(meta), { flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    const prev = await readMeta(dir);
    if (!prev || prev.total !== total || prev.size !== size || prev.ext !== ext) throw new HttpError(409, 'Upload parameters differ from the first chunk', 'UPLOAD_MISMATCH');
  }
  await query("UPDATE projects SET status = 'uploading', updated_at = now() WHERE id = $1 AND status = 'created'", [project.id]);

  // Write via a temp file and rename, so a chunk is either absent or complete.
  const tmp = path.join(chunksDir, `${index}.${randomBytes(6).toString('hex')}.tmp`);
  let bytes = 0;
  try {
    const limiter = new TransformStream<Uint8Array, Uint8Array>({
      transform(c, ctl) {
        bytes += c.byteLength;
        if (bytes > expected) ctl.error(new HttpError(422, 'Chunk longer than expected', 'CHUNK_SIZE_MISMATCH'));
        else ctl.enqueue(c);
      },
    });
    await pipeline(Readable.fromWeb(body.pipeThrough(limiter) as never), createWriteStream(tmp));
    if (bytes !== expected) throw new HttpError(422, 'Chunk shorter than expected', 'CHUNK_SIZE_MISMATCH');
    await rename(tmp, path.join(chunksDir, String(index)));
  } catch (e) {
    await rm(tmp, { force: true });
    if (e instanceof HttpError) throw e;
    if (bytes > expected) throw new HttpError(422, 'Chunk longer than expected', 'CHUNK_SIZE_MISMATCH');
    throw e;
  }

  const have = await receivedChunks(dir);
  if (have.length === total) await assemble(user, project.id, meta, dir);
  return { received: have.length, total };
}

async function assemble(user: SessionUser, projectId: number, meta: UploadMeta, dir: string): Promise<void> {
  // Atomic claim: only one concurrent final-chunk request wins.
  const claimed = await query("UPDATE projects SET status = 'assembling' WHERE id = $1 AND status = 'uploading' RETURNING id", [projectId]);
  if (!claimed.length) return;
  const final = path.join(dir, `source.${meta.ext}`);
  const tmp = `${final}.tmp`;
  const revert = () => query("UPDATE projects SET status = 'uploading' WHERE id = $1", [projectId]);
  const cleanTmp = () => rm(tmp, { force: true }).catch(() => {});
  try {
    let sum = 0;
    for (let i = 0; i < meta.total; i++) sum += (await stat(path.join(dir, 'chunks', String(i)))).size;
    if (sum !== meta.size) {
      await revert();
      throw new HttpError(422, 'Uploaded size does not match the declared size', 'UPLOAD_SIZE_MISMATCH');
    }
    const out = createWriteStream(tmp);
    out.setMaxListeners(0); // pipeline adds listeners per chunk; allow unlimited
    try {
      for (let i = 0; i < meta.total; i++) {
        await pipeline(createReadStream(path.join(dir, 'chunks', String(i))), out, { end: false });
      }
    } catch (e) {
      out.destroy();
      throw e;
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    await rename(tmp, final);
  } catch (e) {
    await cleanTmp();
    if (e instanceof HttpError) throw e;
    console.error('assemble failed', e);
    await revert();
    throw new HttpError(500, 'Could not assemble the uploaded file');
  }
  await rm(path.join(dir, 'chunks'), { recursive: true, force: true });
  await query("UPDATE projects SET source_path = $2, status = 'processing', updated_at = now() WHERE id = $1", [projectId, final]);
  await enqueue('proxy', projectId, {});
  await logActivity(user, 'project.upload_complete', String(projectId), { size: meta.size });
}

/** Path of the assembled source file (extension from the whitelist), or null. */
export async function sourceFile(projectId: number): Promise<string | null> {
  const dir = projectDir(projectId);
  for (const ext of ALLOWED_EXTS) {
    const p = path.join(dir, `source.${ext}`);
    if (await exists(p)) return p;
  }
  return null;
}

/**
 * The burned-in render shows the old numbering once segments change: delete it and clear
 * numbered_path so the UI offers a new render. Best effort, called after the change committed;
 * failures are logged, never thrown (the segment change itself already succeeded).
 */
export async function invalidateNumbered(projectId: number): Promise<void> {
  try {
    await rm(path.join(projectDir(projectId), 'numbered.mp4'), { force: true });
  } catch (e) {
    console.error(`could not delete numbered.mp4 of project ${projectId}`, e);
  }
  try {
    await query('UPDATE projects SET numbered_path = NULL WHERE id = $1 AND numbered_path IS NOT NULL', [projectId]);
  } catch (e) {
    console.error(`could not clear numbered_path of project ${projectId}`, e);
  }
}

export const VIDEO_KINDS = ['proxy', 'source', 'numbered'] as const;
export type VideoKind = (typeof VIDEO_KINDS)[number];

export async function videoFile(projectId: number, kind: VideoKind): Promise<string | null> {
  if (kind === 'source') return sourceFile(projectId);
  const p = path.join(projectDir(projectId), `${kind === 'proxy' ? 'proxy' : 'numbered'}.mp4`);
  return (await exists(p)) ? p : null;
}

/** Parse a single-range header. Returns null when invalid/unsatisfiable. */
export function parseRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start: number;
  let end: number;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) return null;
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return null;
  return { start, end };
}

export function streamFile(file: string, start: number, end: number): ReadableStream {
  const nodeStream = createReadStream(file, { start, end });
  return new ReadableStream<Uint8Array>({
    start(controller) {
      nodeStream.on('data', (chunk: Buffer | string) => {
        if (typeof chunk === 'string') return;
        if (controller.desiredSize === null) return; // consumer has cancelled
        try {
          controller.enqueue(new Uint8Array(chunk));
        } catch {
          // Controller was closed (client disconnected); stop reading.
          nodeStream.destroy();
        }
      });
      nodeStream.on('end', () => {
        try {
          controller.close();
        } catch {
          // Already closed by cancel – fine.
        }
      });
      nodeStream.on('error', (err) => {
        try {
          controller.error(err);
        } catch {
          // Controller already closed – nothing to propagate.
        }
      });
    },
    cancel() {
      nodeStream.destroy();
    },
  });
}

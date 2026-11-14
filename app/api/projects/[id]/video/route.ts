import { stat } from 'node:fs/promises';
import { errorResponse, HttpError } from '@/lib/http';
import { requireUser } from '@/lib/auth/provider';
import { assertOwnerOrAdmin, parseProjectId, parseRange, streamFile, videoFile, VIDEO_KINDS, type VideoKind } from '@/lib/storage';

export const dynamic = 'force-dynamic';

const TYPES: Record<string, string> = { mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm' };

export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    const user = await requireUser(req);
    const id = parseProjectId(params.id);
    await assertOwnerOrAdmin(user, id);
    const kind = new URL(req.url).searchParams.get('kind') ?? 'proxy';
    if (!(VIDEO_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, 'Invalid kind');
    const file = await videoFile(id, kind as VideoKind);
    if (!file) throw new HttpError(404, 'Video not available yet');
    const { size } = await stat(file);
    const headers: Record<string, string> = {
      'Accept-Ranges': 'bytes',
      'Content-Type': TYPES[file.split('.').pop() ?? ''] ?? 'application/octet-stream',
      'Cache-Control': 'private, no-store',
    };
    const range = req.headers.get('range');
    if (range === null) {
      return new Response(streamFile(file, 0, Math.max(0, size - 1)), { status: 200, headers: { ...headers, 'Content-Length': String(size) } });
    }
    const r = parseRange(range, size);
    if (!r) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
    return new Response(streamFile(file, r.start, r.end), {
      status: 206,
      headers: { ...headers, 'Content-Range': `bytes ${r.start}-${r.end}/${size}`, 'Content-Length': String(r.end - r.start + 1) },
    });
  } catch (e) {
    return errorResponse(e);
  }
}

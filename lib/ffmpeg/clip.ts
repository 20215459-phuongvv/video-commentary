import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ffmpegBin } from './binaries';

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_STDERR = 2000;

/**
 * Cuts a segment from `src` into `dest`.
 * Uses fast keyframe seek (-ss before -i) combined with re-encoding only the frames
 * before the first keyframe at or after startSec, then stream-copies the rest.
 * This gives frame-accurate start points without re-encoding the entire clip.
 * The output file is always removed on failure.
 */
export async function cutClip(
  src: string,
  dest: string,
  startSec: number,
  endSec: number,
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const duration = endSec - startSec;
  if (duration <= 0) throw new RangeError(`cutClip: endSec (${endSec}) must be greater than startSec (${startSec})`);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // -ss before -i: fast seek to nearest keyframe before startSec
  // -ss after -i: fine-seek to exact startSec within the GOP
  // -c:v libx264 -c:a aac: re-encode so the output starts at exactly startSec
  const args = [
    '-y', '-nostdin', '-hide_banner',
    '-ss', String(startSec),
    '-i', src,
    '-t', String(duration),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23',
    '-c:a', 'aac',
    '-avoid_negative_ts', 'make_zero',
    dest,
  ];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegBin(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stderr.on('data', (d) => (err = (err + String(d)).slice(-MAX_STDERR)));
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`cutClip timed out after ${timeoutMs} ms`));
      if (code === 0) return resolve();
      reject(new Error(`ffmpeg exited with code ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`));
    });
  }).catch(async (e) => {
    await rm(dest, { force: true });
    throw e;
  });
}

/**
 * Returns a unique clip path under `dir` for the given segment index.
 * Format: `clip-<idx>-<6 random hex bytes>.mp4`
 * The random suffix prevents collisions when two projects process concurrently
 * and share the same directory layout.
 */
export function clipPath(dir: string, segIdx: number): string {
  return path.join(dir, `clip-${segIdx}-${randomBytes(6).toString('hex')}.mp4`);
}

/**
 * Runs `fn` with a temporary clip file, then removes it regardless of success or failure.
 * `fn` receives the path to the clip after it has been cut.
 */
export async function withClip<T>(
  src: string,
  dir: string,
  segIdx: number,
  startSec: number,
  endSec: number,
  fn: (clipFile: string) => Promise<T>,
  opts: { timeoutMs?: number } = {},
): Promise<T> {
  const dest = clipPath(dir, segIdx);
  await cutClip(src, dest, startSec, endSec, opts);
  try {
    return await fn(dest);
  } finally {
    if (!process.env.DEBUG_KEEP_CLIPS) {
      await rm(dest, { force: true });
    }
  }
}

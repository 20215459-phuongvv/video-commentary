import { spawn } from 'node:child_process';
import { ffmpegBin, ffprobeBin } from './binaries';

export const PROXY_TIMEOUT_MS = 60 * 60 * 1000;
const PROBE_TIMEOUT_MS = 2 * 60 * 1000;

/** Run a binary; on `timeoutMs` it is SIGKILLed (like scenes.ts) and the promise rejects with `<label> timed out`. */
function run(
  bin: string,
  args: string[],
  onStderr?: (chunk: string) => void,
  opts: { timeoutMs?: number; label?: string } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let timedOut = false;
    const timeoutMs = opts.timeoutMs;
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => {
      const s = String(d);
      err = (err + s).slice(-4000);
      onStderr?.(s);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`${opts.label ?? bin} timed out after ${timeoutMs} ms`));
      if (code === 0) resolve(out);
      else reject(new Error(`${bin} exited with code ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`));
    });
  });
}

/** Duration in seconds, via ffprobe. */
export async function probeDuration(file: string): Promise<number> {
  const out = await run(ffprobeBin(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], undefined, {
    timeoutMs: PROBE_TIMEOUT_MS,
    label: 'ffprobe',
  });
  const d = parseFloat(out.trim());
  if (!Number.isFinite(d)) throw new Error('Could not read video duration');
  return d;
}

const TIME_RE = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/g;

/**
 * Transcode to an h264/aac proxy (max 720p, faststart).
 * `onProgress` receives a 0-100 percentage parsed from ffmpeg's `time=` output.
 * A transcode running longer than `opts.timeoutMs` (default 60 min) is killed with SIGKILL.
 */
export async function makeProxy(
  src: string,
  dest: string,
  onProgress?: (pct: number) => void,
  opts: { timeoutMs?: number; ffmpeg?: string } = {},
): Promise<{ durationSec: number }> {
  const total = await probeDuration(src);
  const args = [
    '-y', '-nostdin', '-i', src,
    // Height capped at 720 and forced even (libx264 yuv420p rejects odd sizes); -2 keeps the width even.
    '-vf', "scale=-2:'min(720,trunc(ih/2)*2)'",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart',
    dest,
  ];
  await run(opts.ffmpeg ?? ffmpegBin(), args, (s) => {
    if (!onProgress || total <= 0) return;
    let last: RegExpExecArray | null = null;
    for (const m of s.matchAll(TIME_RE)) last = m;
    if (last) {
      const sec = Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
      onProgress(Math.min(99, Math.floor((sec / total) * 100)));
    }
  }, { timeoutMs: opts.timeoutMs ?? PROXY_TIMEOUT_MS, label: 'ffmpeg proxy' });
  return { durationSec: await probeDuration(dest) };
}

import { spawn } from 'node:child_process';
import { ffmpegBin } from './binaries';

export const DEFAULT_SCENE_THRESHOLD = 0.3;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const PTS_RE = /pts_time:(-?\d+(?:\.\d+)?)/;
const MAX_LINE = 4096;
const MAX_STDERR = 4000;

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * Scene-change times in seconds (ascending, de-duplicated, 3 decimals), from ffmpeg's
 * `select='gt(scene,T)'`. Output is parsed line by line as it streams, so memory stays bounded.
 */
export async function detectScenes(
  file: string,
  threshold = DEFAULT_SCENE_THRESHOLD,
  opts: { timeoutMs?: number } = {},
): Promise<number[]> {
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError('threshold must be a number between 0 and 1');
  }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const args = [
    '-nostdin', '-hide_banner', '-i', file,
    '-vf', `select='gt(scene,${threshold})',metadata=print:file=-`,
    '-an', '-f', 'null', '-',
  ];
  return new Promise<number[]>((resolve, reject) => {
    const child = spawn(ffmpegBin(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const times: number[] = [];
    let carry = '';
    let err = '';
    let timedOut = false;
    const feed = (line: string) => {
      const m = PTS_RE.exec(line);
      if (m) times.push(Number(m[1]));
    };
    child.stdout.on('data', (d) => {
      carry += String(d);
      const lines = carry.split('\n');
      carry = lines.pop()!.slice(-MAX_LINE);
      lines.forEach(feed);
    });
    child.stderr.on('data', (d) => (err = (err + String(d)).slice(-MAX_STDERR)));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`scene detection timed out after ${timeoutMs} ms`));
      if (code !== 0) {
        return reject(new Error(`ffmpeg exited with code ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`));
      }
      feed(carry);
      resolve([...new Set(times.filter((t) => Number.isFinite(t) && t >= 0).map(r3))].sort((a, b) => a - b));
    });
  });
}

/**
 * Moves each guess to the nearest cut within `windowSec` (ties pick the earlier cut); guesses with no
 * cut in range stay. The result is ascending and de-duplicated.
 */
export function snapToCuts(guess: number[], cuts: number[], windowSec = 2): number[] {
  const sorted = [...cuts].sort((a, b) => a - b);
  const out = guess.map((g) => {
    let best: number | null = null;
    for (const c of sorted) {
      const d = Math.abs(c - g);
      if (d > windowSec) continue;
      if (best === null || d < Math.abs(best - g)) best = c; // strict: earlier cut wins ties
    }
    return best ?? g;
  });
  return [...new Set(out)].sort((a, b) => a - b);
}

const MIN_GAP = 0.1;

/**
 * Numbered-mode snapping: one output per guess, never collapsing. Each guess snaps to its nearest cut
 * within `windowSec` (ties pick the earlier cut) unless that would land within MIN_GAP of 0, of the
 * neighbouring starts, or of `durationSec`; then the guess stays where it was.
 */
export function snapGuessesPreservingCount(guess: number[], cuts: number[], windowSec = 2, durationSec?: number): number[] {
  const out = [...guess];
  const sorted = [...cuts].sort((a, b) => a - b);
  for (let i = 0; i < guess.length; i++) {
    const g = guess[i];
    let best: number | null = null;
    for (const c of sorted) {
      const d = Math.abs(c - g);
      if (d <= windowSec && (best === null || d < Math.abs(best - g))) best = c;
    }
    if (best === null || best === g) continue;
    const prev = i === 0 ? 0 : out[i - 1];
    const next = i + 1 < out.length ? out[i + 1] : undefined;
    const ok =
      best - prev >= MIN_GAP - 1e-9 &&
      (next === undefined || next - best >= MIN_GAP - 1e-9) &&
      (durationSec === undefined || durationSec - best >= MIN_GAP - 1e-9);
    if (ok) out[i] = best;
  }
  return out;
}

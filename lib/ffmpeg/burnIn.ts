import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { Seg } from '@/lib/segments/rules';
import { ffmpegBin, ffprobeBin } from './binaries';
import { probeDuration } from './proxy';

// NOTE: the ffmpeg used in production must be built with libass (the `ass` filter).
const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000;
const MAX_STDERR = 4000;
const TIME_RE = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/g;
const FONT_NAME = 'DejaVu Sans'; // family of assets/fonts/DejaVuSans-Bold.ttf

type BurnSeg = Pick<Seg, 'idx' | 'startSec' | 'endSec'>;

/** Directory with the vendored font (resolved at runtime, no system fonts or fontconfig). */
export const FONT_FILE = 'DejaVuSans-Bold.ttf';

/**
 * Directory with the vendored font. `FONTS_DIR` overrides (used exclusively when set); otherwise the first of
 * module-relative (`<repo>/assets/fonts`) and cwd-relative candidates that contains the font; else the module-relative one.
 */
export function fontsDir(): string {
  const override = process.env.FONTS_DIR;
  if (override) return override;
  const candidates: string[] = [];
  try {
    candidates.push(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'fonts'));
  } catch {
    // import.meta.url unavailable or not a file URL: fall through to cwd
  }
  candidates.push(path.join(process.cwd(), 'assets', 'fonts'));
  return candidates.find((d) => existsSync(path.join(d, FONT_FILE))) ?? candidates[0];
}

/** Throws a clear error when the vendored font is missing (libass would silently fall back to other fonts). */
export function assertFontPresent(dir: string): void {
  if (!existsSync(path.join(dir, FONT_FILE))) throw new Error(`burn-in font not found at ${dir}`);
}

/** Frame size as ffmpeg's auto-rotation presents it to filters: width/height swap for +-90/270 degree rotations. */
export function effectiveSize(v: { width: number; height: number; rotation?: number | null }): { width: number; height: number } {
  const r = Number.isFinite(v.rotation) ? Math.abs(Math.round(v.rotation as number)) % 180 : 0;
  return r === 90 ? { width: v.height, height: v.width } : { width: v.width, height: v.height };
}

/**
 * Escapes a value for an ffmpeg filter option, at both levels: the option level (`\ : '`) first,
 * then the filtergraph level (`\ ' [ ] , ;`), as the ffmpeg-filters docs prescribe.
 */
export function escapeFilterValue(v: string): string {
  const option = v.replace(/[\\:']/g, (c) => `\\${c}`);
  return option.replace(/[\\'[\],;]/g, (c) => `\\${c}`);
}

/** ASS timestamp H:MM:SS.cc (centisecond rounding). */
export function assTime(sec: number): string {
  const cs = Math.round(sec * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${h}:${p2(m)}:${p2(s)}.${p2(c)}`;
}

/**
 * Full ASS file: one bold, white, boxed, bottom-right style and one Dialogue per segment showing its idx
 * from the segment start for `min(showSec, segment length)` seconds.
 */
export function buildBurnInAss(segs: BurnSeg[], showSec: number, video: { width: number; height: number }): string {
  if (!Number.isFinite(showSec) || showSec <= 0) throw new RangeError('showSec must be a positive number');
  const { width, height } = video;
  const size = Math.max(8, Math.round(height / 8));
  const margin = Math.max(8, Math.round((height * 40) / 1080));
  const pad = Math.max(2, Math.round(size / 8)); // box padding via Outline width
  const box = '&H99000000'; // ~40% opaque black (ASS alpha: 00 opaque, FF transparent)
  const lines = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding',
    `Style: Num,${FONT_NAME},${size},&H00FFFFFF,&H00FFFFFF,${box},${box},-1,0,0,0,100,100,0,0,3,${pad},0,3,${margin},${margin},${margin},1`,
    '',
    '[Events]',
    'Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text',
  ];
  for (const s of segs) {
    const end = Math.min(s.startSec + showSec, s.endSec);
    lines.push(`Dialogue: 0,${assTime(s.startSec)},${assTime(end)},Num,,0,0,0,,${s.idx}`);
  }
  return lines.join('\n') + '\n';
}

export function buildAssArgs(src: string, out: string, assFile: string, fonts: string, audio: boolean): string[] {
  return [
    '-y', '-nostdin', '-hide_banner', '-i', src,
    '-vf', `ass=${escapeFilterValue(assFile)}:fontsdir=${escapeFilterValue(fonts)},scale=trunc(iw/2)*2:trunc(ih/2)*2`,
    '-map', '0:v:0', ...(audio ? ['-map', '0:a?', '-c:a', 'copy'] : []),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-f', 'mp4', out,
  ];
}

function probeSize(file: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const c = spawn(ffprobeBin(), ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', file], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.on('error', reject);
    c.on('close', () => {
      try {
        const st = JSON.parse(out).streams?.[0];
        const width = Number(st?.width);
        const height = Number(st?.height);
        if (!(width > 0 && height > 0)) throw new Error('bad size');
        const side = (st.side_data_list ?? []).find((d: { rotation?: unknown }) => d.rotation !== undefined);
        const rotation = Number(side?.rotation ?? st.tags?.rotate ?? 0);
        resolve(effectiveSize({ width, height, rotation }));
      } catch {
        reject(new Error('Could not read video size'));
      }
    });
  });
}

/**
 * Re-encodes `src` with segment numbers burned in (bottom-right, first `showSec` of each segment) into `dest`.
 * Writes `dest.tmp.mp4` and renames it on success; the temp output and the ASS file are always removed on failure.
 */
export async function renderNumbered(
  src: string,
  dest: string,
  segs: BurnSeg[],
  showSec: number,
  onProgress?: (pct: number) => void,
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fonts = fontsDir();
  assertFontPresent(fonts);
  const [size, total] = await Promise.all([probeSize(src), probeDuration(src)]);
  const ass = buildBurnInAss(segs, showSec, size);
  const tmp = `${dest}.tmp.mp4`;
  const assFile = path.join(path.dirname(dest), `.burnin-${randomBytes(6).toString('hex')}.ass`);
  const hasAudio = await new Promise<boolean>((resolve) => {
    const c = spawn(ffprobeBin(), ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', src], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.on('error', () => resolve(false));
    c.on('close', () => resolve(out.trim().length > 0));
  });
  try {
    await writeFile(assFile, ass);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(ffmpegBin(), buildAssArgs(src, tmp, assFile, fonts, hasAudio), { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      child.stderr.on('data', (d) => {
        const s = String(d);
        err = (err + s).slice(-MAX_STDERR);
        if (!onProgress || total <= 0) return;
        let last: RegExpExecArray | null = null;
        for (const m of s.matchAll(TIME_RE)) last = m;
        if (last) onProgress(Math.min(99, Math.floor(((Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3])) / total) * 100)));
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (timedOut) return reject(new Error(`burn-in render timed out after ${timeoutMs} ms`));
        if (code === 0) return resolve();
        reject(new Error(`ffmpeg exited with code ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`));
      });
    });
    await rename(tmp, dest);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  } finally {
    await rm(assFile, { force: true });
  }
}

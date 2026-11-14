import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ffmpegBin } from './binaries';
import { probeDuration } from './proxy';
import { buildBurnInAss, escapeFilterValue, renderNumbered, assTime, buildAssArgs, effectiveSize, fontsDir } from './burnIn';
import { ffprobeBin } from './binaries';

const VIDEO = { width: 320, height: 240 };
const segs = [
  { idx: 1, startSec: 0, endSec: 2 },
  { idx: 2, startSec: 2, endSec: 4 },
  { idx: 3, startSec: 4, endSec: 6 },
];
const dialogues = (ass: string) => ass.split('\n').filter((l) => l.startsWith('Dialogue:'));

describe('effectiveSize', () => {
  it('swaps for +-90/270 only', () => {
    const v = { width: 1920, height: 1080 };
    for (const r of [90, -90, 270, -270, 450]) expect(effectiveSize({ ...v, rotation: r })).toEqual({ width: 1080, height: 1920 });
    for (const r of [0, 180, -180, undefined, null, NaN]) expect(effectiveSize({ ...v, rotation: r })).toEqual(v);
  });
});

describe('assTime', () => {
  it('formats H:MM:SS.cc with centisecond rounding and hours', () => {
    expect(assTime(0)).toBe('0:00:00.00');
    expect(assTime(61.234)).toBe('0:01:01.23');
    expect(assTime(3725.999)).toBe('1:02:06.00');
    expect(assTime(0.005)).toBe('0:00:00.01');
  });
});

describe('buildBurnInAss', () => {
  it('has script info, one style and one Dialogue per segment with correct ranges', () => {
    const ass = buildBurnInAss(segs, 1, VIDEO);
    expect(ass).toContain('[Script Info]');
    expect(ass).toContain('PlayResX: 320');
    expect(ass).toContain('PlayResY: 240');
    const style = ass.split('\n').filter((l) => l.startsWith('Style:'));
    expect(style).toHaveLength(1);
    const f = style[0].replace('Style: ', '').split(',');
    expect(f[1]).toBe('DejaVu Sans'); // fontname
    expect(Number(f[2])).toBe(30); // height/8
    expect(f[7]).toBe('-1'); // bold
    expect(f[15]).toBe('3'); // BorderStyle box
    expect(f[18]).toBe('3'); // Alignment bottom-right
    expect(f[3]).toBe('&H00FFFFFF'); // white
    expect(f[6]).toMatch(/^&H[0-9A-F]{2}000000$/); // dark back colour
    expect(f[6].slice(2, 4)).not.toBe('00'); // semi-transparent
    const d = dialogues(ass);
    expect(d).toHaveLength(3);
    expect(d[0]).toMatch(/^Dialogue: 0,0:00:00\.00,0:00:01\.00,Num,,0,0,0,,1$/);
    expect(d[1]).toMatch(/,0:00:02\.00,0:00:03\.00,Num,,0,0,0,,2$/);
    expect(d[2]).toMatch(/,0:00:04\.00,0:00:05\.00,Num,,0,0,0,,3$/);
  });

  it('caps showSec at the segment length', () => {
    const ass = buildBurnInAss([{ idx: 1, startSec: 10, endSec: 10.5 }, { idx: 2, startSec: 10.5, endSec: 20 }], 3, VIDEO);
    const d = dialogues(ass);
    expect(d[0]).toContain('0:00:10.00,0:00:10.50,');
    expect(d[1]).toContain('0:00:10.50,0:00:13.50,');
  });

  it('rejects non-positive or non-finite showSec', () => {
    expect(() => buildBurnInAss(segs, 0, VIDEO)).toThrow(RangeError);
    expect(() => buildBurnInAss(segs, -1, VIDEO)).toThrow(RangeError);
    expect(() => buildBurnInAss(segs, NaN, VIDEO)).toThrow(RangeError);
  });

  it('300 segments produce 300 Dialogue lines and a short command line', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ idx: i + 1, startSec: i * 2, endSec: i * 2 + 2 }));
    const ass = buildBurnInAss(many, 1, VIDEO);
    expect(dialogues(ass)).toHaveLength(300);
    const args = buildAssArgs('/in.mp4', '/out.tmp.mp4', '/p/burn.ass', '/assets/fonts', true);
    expect(args.join(' ').length).toBeLessThan(500);
    expect(args.join(' ')).not.toContain('Dialogue');
  });
});

describe('escapeFilterValue', () => {
  it('escapes at option and filtergraph level', () => {
    expect(escapeFilterValue("/a:b/it's/c\\d[1],2;3")).toBe(String.raw`/a\\:b/it\\\'s/c\\\\d\[1\]\,2\;3`);
  });
  it('a path with specials survives a real ffmpeg run', () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bi esc:'[x],"));
    try {
      const ass = path.join(dir, 'a.ass');
      writeFileSync(ass, buildBurnInAss([{ idx: 1, startSec: 0, endSec: 1 }], 1, VIDEO));
      const fonts = path.join(process.cwd(), 'assets/fonts');
      const r = spawnSync(ffmpegBin(), ['-nostdin', '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=1:r=10', '-vf', `ass=${escapeFilterValue(ass)}:fontsdir=${escapeFilterValue(fonts)}`, '-f', 'null', '-']);
      expect(r.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

let dir: string;
let withAudio: string;
let noAudio: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'burnin-'));
  withAudio = path.join(dir, 'a.mp4');
  noAudio = path.join(dir, 'n.mp4');
  const base = ['-y', '-f', 'lavfi', '-i', 'color=c=black:size=320x240:rate=10:duration=6'];
  const a = spawnSync(ffmpegBin(), [...base, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-shortest', '-pix_fmt', 'yuv420p', '-c:a', 'aac', withAudio]);
  const n = spawnSync(ffmpegBin(), [...base, '-pix_fmt', 'yuv420p', noAudio]);
  if (a.status !== 0 || n.status !== 0) throw new Error('fixture failed');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const hasAudio = (f: string) => spawnSync(ffmpegBin(), ['-i', f, '-f', 'null', '-']).stderr.toString().includes('Audio:');

function gray(file: string, t: number): Buffer {
  const r = spawnSync(ffmpegBin(), ['-nostdin', '-ss', String(t), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 24 });
  expect(r.status).toBe(0);
  return r.stdout;
}

describe('renderNumbered', () => {
  it('burns numbers bottom-right only during the first showSec of each segment (pixel test)', async () => {
    const dest = path.join(dir, 'out', 'numbered.mp4');
    mkdirSync(path.dirname(dest), { recursive: true });
    const pct: number[] = [];
    await renderNumbered(withAudio, dest, segs, 1, (p) => pct.push(p));
    expect(existsSync(dest)).toBe(true);
    expect(readdirSync(path.dirname(dest))).toEqual(['numbered.mp4']); // temp + ass cleaned up
    expect(hasAudio(dest)).toBe(true);
    expect(Math.abs((await probeDuration(dest)) - 6)).toBeLessThan(0.3);
    expect(pct.length).toBeGreaterThan(0);
    const W = 320;
    const H = 240;
    for (const s of segs) {
      const on = gray(dest, s.startSec + 0.5);
      const off = gray(dest, s.startSec + 1 + 0.5);
      let brCount = 0;
      let rest = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const diff = Math.abs(on[y * W + x] - off[y * W + x]);
          if (x >= W * 0.6 && y >= H * 0.6) {
            if (diff > 60) brCount++;
          } else if (diff > 8) rest++;
        }
      }
      expect(brCount).toBeGreaterThan(100);
      expect(rest).toBe(0);
    }
  });

  it('works for a source without audio and overwrites an existing output atomically', async () => {
    const dest = path.join(dir, 'out2', 'numbered.mp4');
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, 'old');
    await renderNumbered(noAudio, dest, segs, 1);
    expect(hasAudio(dest)).toBe(false);
    expect(await probeDuration(dest)).toBeGreaterThan(5);
    expect(readdirSync(path.dirname(dest))).toEqual(['numbered.mp4']);
  });

  it('on failure removes temp and ass files and leaves dest alone', async () => {
    const dest = path.join(dir, 'out3', 'numbered.mp4');
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, 'old');
    await expect(renderNumbered(path.join(dir, 'missing.mp4'), dest, segs, 1)).rejects.toThrow();
    expect(readdirSync(path.dirname(dest))).toEqual(['numbered.mp4']);
  });

  it('kills ffmpeg on timeout and cleans up', async () => {
    const dest = path.join(dir, 'out4', 'numbered.mp4');
    mkdirSync(path.dirname(dest), { recursive: true });
    await expect(renderNumbered(withAudio, dest, segs, 1, undefined, { timeoutMs: 1 })).rejects.toThrow(/timed out/);
    expect(readdirSync(path.dirname(dest))).toEqual([]);
  });
});

const probeWH = (f: string) => {
  const r = spawnSync(ffprobeBin(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', f]);
  return r.stdout.toString().trim();
};

describe('renderNumbered edge cases', () => {
  it('rotated source: numbers are not stretched and sit bottom-right of the displayed frame', async () => {
    const rot = path.join(dir, 'rot.mp4');
    const r = spawnSync(ffmpegBin(), ['-y', '-display_rotation', '90', '-i', withAudio, '-c', 'copy', rot]);
    expect(r.status).toBe(0);
    const dest = path.join(dir, 'rotout', 'numbered.mp4');
    mkdirSync(path.dirname(dest), { recursive: true });
    await renderNumbered(rot, dest, segs, 1);
    expect(probeWH(dest)).toBe('240x320');
    const W = 240;
    const H = 320;
    const on = gray(dest, 0.5);
    const off = gray(dest, 1.5);
    let minX = W;
    let minY = H;
    let rest = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const d = Math.abs(on[y * W + x] - off[y * W + x]);
        if (d > 60) {
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
        }
        if (d > 8 && !(x >= W * 0.5 && y >= H * 0.7)) rest++;
      }
    }
    expect(minX).toBeGreaterThanOrEqual(W * 0.5); // number in the right half
    expect(minY).toBeGreaterThanOrEqual(H * 0.7); // and bottom 30% (font ~h/8, not stretched)
    expect(rest).toBe(0);
  });

  it('odd-sized source renders and yields even dimensions', async () => {
    const odd = path.join(dir, 'odd.mp4');
    const g = spawnSync(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', 'color=c=black:size=321x241:rate=10:duration=2', '-pix_fmt', 'yuv444p', '-c:v', 'libx264', odd]);
    expect(g.status).toBe(0);
    const dest = path.join(dir, 'oddout', 'numbered.mp4');
    mkdirSync(path.dirname(dest), { recursive: true });
    await renderNumbered(odd, dest, [{ idx: 1, startSec: 0, endSec: 2 }], 1);
    expect(probeWH(dest)).toBe('320x240');
  });
});

describe('font directory', () => {
  it('FONTS_DIR override is used', () => {
    const prev = process.env.FONTS_DIR;
    process.env.FONTS_DIR = '/some/where';
    try {
      expect(fontsDir()).toBe('/some/where');
    } finally {
      if (prev === undefined) delete process.env.FONTS_DIR;
      else process.env.FONTS_DIR = prev;
    }
  });
  it('default resolves to the repo font independent of cwd', () => {
    const spy = vi.spyOn(process, 'cwd').mockReturnValue(tmpdir());
    try {
      expect(existsSync(path.join(fontsDir(), 'DejaVuSans-Bold.ttf'))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
  it('missing font fails before ffmpeg runs, leaving no files', async () => {
    const empty = mkdtempSync(path.join(tmpdir(), 'nofont-'));
    const prev = process.env.FONTS_DIR;
    process.env.FONTS_DIR = empty;
    const dest = path.join(dir, 'nofont', 'numbered.mp4');
    mkdirSync(path.dirname(dest), { recursive: true });
    try {
      await expect(renderNumbered(withAudio, dest, segs, 1)).rejects.toThrow(`burn-in font not found at ${empty}`);
      expect(readdirSync(path.dirname(dest))).toEqual([]);
    } finally {
      if (prev === undefined) delete process.env.FONTS_DIR;
      else process.env.FONTS_DIR = prev;
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

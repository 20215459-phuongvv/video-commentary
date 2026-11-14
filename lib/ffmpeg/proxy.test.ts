import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ffmpegBin, ffprobeBin } from './binaries';
import { PROXY_TIMEOUT_MS, makeProxy } from './proxy';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'proxy-test-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const gen = (out: string, withAudio: boolean) => {
  const args = ['-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=3'];
  if (withAudio) args.push('-f', 'lavfi', '-i', 'sine=frequency=440:duration=3');
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', ...(withAudio ? ['-c:a', 'aac'] : []), out);
  const r = spawnSync(ffmpegBin(), args);
  if (r.status !== 0) throw new Error(String(r.stderr));
};

describe('makeProxy', () => {
  it('makeProxy returns duration within 0.5 s on a 3 s fixture', async () => {
    const src = path.join(dir, 'a.mp4');
    gen(src, true);
    const dest = path.join(dir, 'proxy.mp4');
    const { durationSec } = await makeProxy(src, dest);
    expect(Math.abs(durationSec - 3)).toBeLessThan(0.5);
    expect(existsSync(dest)).toBe(true);
  });

  it('works for video without an audio track', async () => {
    const src = path.join(dir, 'silent.mp4');
    gen(src, false);
    const { durationSec } = await makeProxy(src, path.join(dir, 'silent-proxy.mp4'));
    expect(Math.abs(durationSec - 3)).toBeLessThan(0.5);
  });

  it('rejects when the source is not a video', async () => {
    await expect(makeProxy(path.join(dir, 'missing.mp4'), path.join(dir, 'x.mp4'))).rejects.toThrow();
  });
});

describe('makeProxy timeout', () => {
  it('kills a hung ffmpeg with SIGKILL and rejects with a clear message', async () => {
    const src = path.join(dir, 't.mp4');
    gen(src, false);
    const pidFile = path.join(dir, 'fake.pid');
    const fake = path.join(dir, 'fake-ffmpeg.sh');
    writeFileSync(fake, `#!/bin/sh\necho $$ > ${pidFile}\nexec sleep 30\n`);
    chmodSync(fake, 0o755);
    const t0 = Date.now();
    await expect(makeProxy(src, path.join(dir, 'hung.mp4'), undefined, { timeoutMs: 300, ffmpeg: fake })).rejects.toThrow(
      'ffmpeg proxy timed out after 300 ms',
    );
    expect(Date.now() - t0).toBeLessThan(5000);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow(); // process is gone
  });

  it('defaults to a 60 minute timeout', () => {
    expect(PROXY_TIMEOUT_MS).toBe(60 * 60 * 1000);
  });
});

describe('makeProxy dimensions', () => {
  it('an odd-sized 321x241 source yields a valid even-sized proxy', async () => {
    const src = path.join(dir, 'odd.mkv');
    // libx264 4:4:4 accepts odd dimensions, so the fixture itself can be odd-sized.
    const r = spawnSync(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', 'testsrc=size=321x241:rate=10:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv444p', src]);
    if (r.status !== 0) throw new Error(String(r.stderr));
    const dest = path.join(dir, 'odd-proxy.mp4');
    await makeProxy(src, dest);
    const probe = spawnSync(ffprobeBin(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,pix_fmt', '-of', 'csv=p=0', dest]);
    const [w, h, fmt] = String(probe.stdout).trim().split(',');
    expect(Number(w) % 2).toBe(0);
    expect(Number(h) % 2).toBe(0);
    expect(Number(h)).toBe(240);
    expect(fmt).toBe('yuv420p');
  });
});

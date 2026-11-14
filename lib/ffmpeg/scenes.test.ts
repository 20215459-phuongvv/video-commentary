import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { genThreeClips } from './testFixtures';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ffmpegBin } from './binaries';
import { detectScenes, snapGuessesPreservingCount, snapToCuts } from './scenes';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'scenes-test-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('detectScenes', () => {
  it('detectScenes finds the 2 cuts in a generated 3-clip fixture within 0.3 s', async () => {
    const f = path.join(dir, 'three.mp4');
    genThreeClips(f);
    const cuts = await detectScenes(f);
    expect(cuts).toHaveLength(2);
    expect(Math.abs(cuts[0] - 2)).toBeLessThan(0.3);
    expect(Math.abs(cuts[1] - 4)).toBeLessThan(0.3);
  });

  it('returns no cuts for a static video', async () => {
    const f = path.join(dir, 'static.mp4');
    spawnSync(ffmpegBin(), ['-y', '-f', 'lavfi', '-i', 'color=c=red:size=160x120:rate=10:duration=2', '-pix_fmt', 'yuv420p', f]);
    expect(await detectScenes(f)).toEqual([]);
  });

  it('rejects for a missing file', async () => {
    await expect(detectScenes(path.join(dir, 'nope.mp4'))).rejects.toThrow();
  });

  it('kills ffmpeg and rejects on timeout', async () => {
    const f = path.join(dir, 'three.mp4');
    await expect(detectScenes(f, 0.3, { timeoutMs: 1 })).rejects.toThrow(/timed out/);
  });

  it('rejects an invalid threshold', async () => {
    await expect(detectScenes('x', Number.NaN)).rejects.toThrow(/threshold/);
  });
});

describe('snapToCuts', () => {
  it('snapToCuts moves 29.2 to 28.9 when a cut exists at 28.9', () => {
    expect(snapToCuts([29.2], [10, 28.9, 50])).toEqual([28.9]);
  });
  it('snapToCuts leaves a guess with no cut within 2 s', () => {
    expect(snapToCuts([29.2], [10, 50])).toEqual([29.2]);
  });
  it('picks the earlier cut on a tie', () => {
    expect(snapToCuts([10], [9, 11])).toEqual([9]);
  });
  it('collapses guesses that snap to the same cut and stays ascending', () => {
    expect(snapToCuts([5, 5.5, 20], [5.2])).toEqual([5.2, 20]);
  });
  it('respects a custom window', () => {
    expect(snapToCuts([10], [11.5], 1)).toEqual([10]);
    expect(snapToCuts([10], [11.5], 2)).toEqual([11.5]);
  });
});

describe('snapGuessesPreservingCount', () => {
  it('never collapses: guesses 10.1 and 11.9 with a single cut at 11.0 stay two distinct starts', () => {
    const out = snapGuessesPreservingCount([10.1, 11.9], [11.0]);
    expect(out).toHaveLength(2);
    expect(out[1] - out[0]).toBeGreaterThanOrEqual(0.1);
    expect(out).toEqual([11.0, 11.9]);
  });
  it('keeps a guess unsnapped when the cut lies within 0.1 s of 0', () => {
    expect(snapGuessesPreservingCount([1.5], [0.05])).toEqual([1.5]);
  });
  it('keeps a guess unsnapped when the cut is within 0.1 s of the end', () => {
    expect(snapGuessesPreservingCount([9], [9.95], 2, 10)).toEqual([9]);
  });
  it('snaps normally when nothing collides', () => {
    expect(snapGuessesPreservingCount([29.2, 60], [28.9], 2)).toEqual([28.9, 60]);
  });
});

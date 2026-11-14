import { describe, expect, it, vi } from 'vitest';
import type { GeminiPool } from '@/lib/gemini/pool';
import { ProposeError, proposeNumberedStarts, NUMBERED_PROMPT } from './propose';

const poolReturning = (text: string) => {
  const generate = vi.fn(async () => ({ text, inputTokens: 1, outputTokens: 1, apiKeyId: 1 }));
  return { pool: { generate } as unknown as GeminiPool, generate };
};
const ref = { localPath: '/tmp/p.mp4' };
const mk = (pool: GeminiPool) => ({ pool, userId: 7, projectId: 3, durationSec: 100, model: 'm' });
const nums = (arr: [number, number][]) => JSON.stringify({ numbers: arr.map(([n, firstSeenSec]) => ({ n, firstSeenSec })) });

describe('proposeNumberedStarts', () => {
  it('returns start times in order and sends schema, prompt, file and ctx', async () => {
    const { pool, generate } = poolReturning(nums([[1, 0], [2, 12.5], [3, 40]]));
    expect(await proposeNumberedStarts(ref, mk(pool))).toEqual([0, 12.5, 40]);
    const [req, ctx] = generate.mock.calls[0] as unknown as [any, any];
    expect(req.responseSchema).toBeTruthy();
    expect(req.parts).toEqual([{ localPath: '/tmp/p.mp4' }, { text: NUMBERED_PROMPT }]);
    expect(req.model).toBe('m');
    expect(ctx).toEqual({ userId: 7, projectId: 3 });
    expect(NUMBERED_PROMPT).toMatch(/BOTTOM-RIGHT/);
  });

  it('proposeNumberedStarts rejects non-monotonic numbers from Gemini', async () => {
    const { pool } = poolReturning(nums([[1, 0], [2, 30], [3, 20]]));
    await expect(proposeNumberedStarts(ref, mk(pool))).rejects.toThrow(ProposeError);
    const { pool: p2 } = poolReturning(nums([[1, 0], [3, 20]]));
    await expect(proposeNumberedStarts(ref, mk(p2))).rejects.toThrow(/consecutive/);
    const { pool: p3 } = poolReturning(nums([[2, 0], [1, 20]]));
    await expect(proposeNumberedStarts(ref, mk(p3))).rejects.toThrow(ProposeError);
  });

  it('rejects times outside the video, duplicates, non-integers, empty and bad JSON', async () => {
    for (const text of [
      nums([[1, 0], [2, 101]]),
      nums([[1, -1]]),
      nums([[1, 5], [2, 5]]),
      nums([[1.5, 5]]),
      JSON.stringify({ numbers: [] }),
      'not json',
      JSON.stringify({ nope: 1 }),
    ]) {
      const { pool } = poolReturning(text);
      await expect(proposeNumberedStarts(ref, mk(pool))).rejects.toThrow(ProposeError);
    }
  });

  it('rejects a start at duration - 0.05 and starts closer than 0.1 s', async () => {
    const { pool } = poolReturning(nums([[1, 0], [2, 99.95]]));
    await expect(proposeNumberedStarts(ref, mk(pool))).rejects.toThrow(ProposeError);
    const { pool: p2 } = poolReturning(nums([[1, 5], [2, 5.05]]));
    await expect(proposeNumberedStarts(ref, mk(p2))).rejects.toThrow(/0\.1/);
    const { pool: p3 } = poolReturning(nums([[1, 0], [2, 99.9]]));
    expect(await proposeNumberedStarts(ref, mk(p3))).toEqual([0, 99.9]);
  });
});

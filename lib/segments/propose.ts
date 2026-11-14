import type { GeminiPool } from '@/lib/gemini/pool';

export class ProposeError extends Error {
  name = 'ProposeError';
}

export const NUMBERED_PROMPT = `You are analysing a video made of consecutive segments. Each segment begins with a large number shown at the BOTTOM-RIGHT corner of the frame. The number is visible only for the first few seconds of its segment and then disappears.

The numbers count up from 1 in order. Find every number n = 1..N that appears in the video, and return for each one the time in seconds (from the start of the video) at which that number FIRST appears.

Rules:
- Return every number from 1 up to the highest number you see, with none skipped.
- Times must be in seconds, strictly increasing as n increases.
- Report the first moment the number is visible, not the moment it disappears.

Answer only with JSON of the form { "numbers": [ { "n": 1, "firstSeenSec": 0.0 }, ... ] }.`;

export const NUMBERED_SCHEMA = {
  type: 'object',
  properties: {
    numbers: {
      type: 'array',
      items: {
        type: 'object',
        properties: { n: { type: 'integer' }, firstSeenSec: { type: 'number' } },
        required: ['n', 'firstSeenSec'],
      },
    },
  },
  required: ['numbers'],
};

const MIN_START_GAP = 0.1;

export type VideoFileRef = { localPath: string; fileUri?: string; fileKeyId?: number };
export type ProposeContext = {
  pool: Pick<GeminiPool, 'generate'>;
  userId: number;
  projectId: number;
  durationSec: number;
  model: string;
};

/** Asks Gemini when each bottom-right number first appears; returns start times (index 0 is n=1). */
export async function proposeNumberedStarts(videoFileRef: VideoFileRef, ctx: ProposeContext): Promise<number[]> {
  const res = await ctx.pool.generate(
    { model: ctx.model, parts: [videoFileRef, { text: NUMBERED_PROMPT }], responseSchema: NUMBERED_SCHEMA },
    { userId: ctx.userId, projectId: ctx.projectId },
  );
  let data: unknown;
  try {
    data = JSON.parse(res.text);
  } catch {
    throw new ProposeError('Gemini returned invalid JSON');
  }
  const list = (data as { numbers?: unknown } | null)?.numbers;
  if (!Array.isArray(list) || list.length === 0) throw new ProposeError('Gemini returned no numbers');
  const starts: number[] = [];
  list.forEach((item: { n?: unknown; firstSeenSec?: unknown }, i) => {
    const n = item?.n;
    const t = item?.firstSeenSec;
    if (typeof n !== 'number' || !Number.isInteger(n)) throw new ProposeError(`Entry ${i + 1}: n must be an integer`);
    if (n !== i + 1) throw new ProposeError(`Numbers must be consecutive from 1: expected ${i + 1}, got ${n}`);
    if (typeof t !== 'number' || !Number.isFinite(t)) throw new ProposeError(`Number ${n}: firstSeenSec must be a number`);
    if (t < 0 || t > ctx.durationSec - MIN_START_GAP + 1e-9) throw new ProposeError(`Number ${n}: time ${t}s is outside the video (0..${ctx.durationSec - MIN_START_GAP}s)`);
    if (i > 0 && t - starts[i - 1] < MIN_START_GAP - 1e-9) throw new ProposeError(`Number ${n}: time ${t}s is not at least ${MIN_START_GAP}s after the previous number`);
    starts.push(t);
  });
  return starts;
}

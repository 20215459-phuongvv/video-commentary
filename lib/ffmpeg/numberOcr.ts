import { getPool } from '@/lib/gemini/pool';
import { getValidatedSetting } from '@/lib/settings';
import type { NumberHit } from '@/lib/segments/numbered';

/** Schema with separate hour/min/sec fields so Gemini never needs to do unit conversion. */
const OCR_SCHEMA = {
  type: 'object',
  properties: {
    numbers: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          n:    { type: 'integer' },
          hour: { type: 'integer' },
          min:  { type: 'integer' },
          sec:  { type: 'integer' },
        },
        required: ['n', 'hour', 'min', 'sec'],
      },
    },
  },
  required: ['numbers'],
};

const PROMPT =
  'This video has a large counter number burned into it (typically bold red or white digits in one corner or the centre). ' +
  'Your task: find every distinct counter value and the timestamp when it FIRST appears. ' +
  'Return the timestamp as SEPARATE hour, minutes, and seconds fields ' +
  '(e.g. 10:06 → hour:0, min:10, sec:6 — and 1:05:30 → hour:1, min:5, sec:30). ' +
  'Rules:\n' +
  '- Only report the burned-in counter — ignore on-screen clocks, watermarks, subtitles, channel names.\n' +
  '- Report each counter value exactly once, at its first appearance.\n' +
  '- Order entries by time ascending.\n' +
  '- If no counter is present, return {"numbers":[]}.\n' +
  'Reply ONLY with JSON: {"numbers":[{"n":<integer>,"hour":<hours>,"min":<minutes 0-59>,"sec":<seconds 0-59>},...]}';

/**
 * Uploads the proxy video to Gemini and asks it to list every burned-in counter
 * value with the timestamp (minutes + seconds) when it first appears.
 * Returns [] when no counter numbers are found.
 */
export async function readBurnedNumbers(
  file: string,
  opts: {
    timeoutMs?: number;
    onProgress?: (pct: number) => void;
    debug?: boolean;
    userId?: number;
    durationSec?: number;
  } = {},
): Promise<NumberHit[]> {
  const pool = getPool();
  const model = await getValidatedSetting('geminiModel');
  const ctx = { userId: opts.userId ?? 0 };

  opts.onProgress?.(5);

  const { fileUri, mimeType, apiKeyId } = await pool.uploadVideo(file, ctx);
  opts.onProgress?.(50);

  if (opts.debug) console.log(`[OCR debug] uploaded fileUri=${fileUri} mimeType=${mimeType} keyId=${apiKeyId}`);

  const res = await pool.generate(
    {
      model,
      parts: [
        { localPath: file, fileUri, mimeType, fileKeyId: apiKeyId },
        { text: PROMPT },
      ],
      responseSchema: OCR_SCHEMA,
    },
    ctx,
  );
  opts.onProgress?.(95);

  if (opts.debug) console.log(`[OCR debug] Gemini response:`, res.text);

  try {
    const parsed = JSON.parse(res.text) as { numbers: { n: number; hour: number; min: number; sec: number }[] };
    if (!Array.isArray(parsed.numbers)) return [];

    const hits: NumberHit[] = parsed.numbers
      .filter((h) =>
        Number.isInteger(h.n) && h.n > 0 &&
        Number.isInteger(h.hour) && h.hour >= 0 &&
        Number.isInteger(h.min) && h.min >= 0 && h.min < 60 &&
        Number.isInteger(h.sec) && h.sec >= 0 && h.sec < 60,
      )
      .map((h) => ({ n: h.n, sec: h.hour * 3600 + h.min * 60 + h.sec }))
      .sort((a, b) => a.sec - b.sec);

    // Deduplicate by counter value; drop hits beyond video duration.
    const deduped: NumberHit[] = [];
    const seen = new Set<number>();
    for (const h of hits) {
      if (seen.has(h.n)) continue;
      if (opts.durationSec !== undefined && h.sec >= opts.durationSec) {
        if (opts.debug) console.log(`[OCR debug] dropping n=${h.n} sec=${h.sec} (>= duration ${opts.durationSec})`);
        continue;
      }
      seen.add(h.n);
      deduped.push(h);
    }

    if (opts.debug) console.log(`[OCR debug] final hits (${deduped.length}):`, JSON.stringify(deduped));
    opts.onProgress?.(100);
    return deduped;
  } catch {
    return [];
  }
}

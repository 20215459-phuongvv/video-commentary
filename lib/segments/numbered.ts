import type { Seg } from './rules';

export type NumberHit = { n: number; sec: number };
export type NumberedSeg = Seg & { label: number | null; excluded: boolean };

/** An opening stretch shorter than this is not treated as an intro (OCR sampling resolution is 0.5 s). */
const MIN_INTRO_SEC = 0.5;
const SNAP_WINDOW_SEC = 0.5;

/**
 * Turns per-sample OCR reads (`null` = nothing read; one entry every 1/fps seconds) into the moment each number
 * first appears. One sample is enough: a number counts when it is larger than the previous accepted number.
 * Missing numbers simply never appear in the result.
 */
export function readsToHits(reads: (number | null)[], fps: number): NumberHit[] {
  const hits: NumberHit[] = [];
  let last = 0;
  for (let i = 0; i < reads.length; i++) {
    const v = reads[i];
    if (v === null || v <= last) continue;
    hits.push({ n: v, sec: i / fps });
    last = v;
  }
  return hits;
}

/**
 * Segments from the detected numbers: each number starts a segment that lasts until the next detected number.
 * Video before the first number becomes an excluded intro segment (label null).
 * Returns null when no hits are provided.
 */
export function buildNumberedSegments(hits: NumberHit[], _cuts: number[], durationSec: number): NumberedSeg[] | null {
  if (!hits.length) return null;

  // Sort by time just in case
  const sorted = [...hits].sort((a, b) => a.sec - b.sec);

  const segs: NumberedSeg[] = [];
  const intro = sorted[0].sec >= MIN_INTRO_SEC;

  // Build boundary list: [0, hit0.sec, hit1.sec, ..., durationSec]
  // If no intro, the first segment starts at 0 and carries label of hit[0].
  const boundaries: number[] = intro
    ? [0, ...sorted.map((h) => h.sec)]
    : [0, ...sorted.slice(1).map((h) => h.sec)];

  const labels: (number | null)[] = intro
    ? [null, ...sorted.map((h) => h.n)]
    : sorted.map((h) => h.n);

  for (let i = 0; i < labels.length; i++) {
    const startSec = boundaries[i];
    const endSec = i + 1 < boundaries.length ? boundaries[i + 1] : durationSec;
    segs.push({
      idx: i + 1,
      startSec,
      endSec,
      description: '',
      descriptionEdited: false,
      stale: false,
      label: labels[i],
      excluded: intro && i === 0,
    });
  }

  return segs;
}

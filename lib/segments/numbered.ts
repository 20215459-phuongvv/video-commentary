import { snapGuessesPreservingCount } from '@/lib/ffmpeg/scenes';
import type { Seg } from './rules';

export type NumberHit = { n: number; sec: number };
export type NumberedSeg = Seg & { label: number | null; excluded: boolean };

/** An opening stretch shorter than this is not treated as an intro. */
const MIN_INTRO_SEC = 0.5;

/**
 * Snap window for aligning Gemini timestamps to scene cuts.
 * Gemini is accurate to ~1 s, so 2 s gives enough room to find the real cut.
 */
const SNAP_WINDOW_SEC = 2;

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

/** Offset added to every snapped timestamp to account for the number appearing slightly after the cut. */
const START_OFFSET_SEC = 0.1;

/**
 * Segments from the detected numbers: each number starts a segment that lasts until the next detected number.
 * Hit timestamps are snapped to the nearest scene cut within SNAP_WINDOW_SEC for millisecond precision,
 * then shifted forward by START_OFFSET_SEC so the segment starts just after the number appears.
 * If no cut is within range, the original timestamp is used (also shifted).
 * Video before the first number becomes an excluded intro segment (label null).
 * Returns null when no hits are provided.
 */
export function buildNumberedSegments(hits: NumberHit[], cuts: number[], durationSec: number): NumberedSeg[] | null {
  if (!hits.length) return null;

  const sorted = [...hits].sort((a, b) => a.sec - b.sec);

  // Snap hit timestamps to scene cuts for millisecond precision.
  const rawSecs = sorted.map((h) => h.sec);
  const snapped = cuts.length > 0
    ? snapGuessesPreservingCount(rawSecs, cuts, SNAP_WINDOW_SEC, durationSec)
    : rawSecs;

  // Shift each snapped timestamp forward by START_OFFSET_SEC, clamped to durationSec.
  const shifted = snapped.map((s) => Math.min(s + START_OFFSET_SEC, durationSec));

  const intro = shifted[0] >= MIN_INTRO_SEC;

  const boundaries: number[] = intro
    ? [0, ...shifted]
    : [0, ...shifted.slice(1)];

  const labels: (number | null)[] = intro
    ? [null, ...sorted.map((h) => h.n)]
    : sorted.map((h) => h.n);

  const segs: NumberedSeg[] = [];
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

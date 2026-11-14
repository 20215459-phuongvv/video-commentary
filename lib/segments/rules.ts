/**
 * Pure segment editing rules (no DB, no I/O). Times are seconds, rounded to
 * milliseconds. All functions return new arrays and never mutate their input.
 * Invariants kept: idx contiguous from 1, first start 0, seg[i].end === seg[i+1].start,
 * last end === duration, every segment at least MIN_SEG_SEC long.
 */
export type Seg = { idx: number; startSec: number; endSec: number; description: string; descriptionEdited: boolean; stale: boolean };

export const MIN_SEG_SEC = 0.1;
const EPS = 1e-6;

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const finite = (x: number, name: string) => {
  if (!Number.isFinite(x)) throw new RangeError(`${name} must be a finite number`);
};
const blank = (s: Seg): Seg => ({ ...s, description: '', descriptionEdited: false, stale: true });

function find(segs: Seg[], idx: number): number {
  const i = segs.findIndex((s) => s.idx === idx);
  if (i < 0) throw new RangeError(`Segment ${idx} does not exist`);
  return i;
}

export function fromBoundaries(starts: number[], durationSec: number): Seg[] {
  finite(durationSec, 'durationSec');
  if (durationSec <= 0) throw new RangeError('durationSec must be positive');
  const dur = r3(durationSec);
  for (const s of starts) {
    finite(s, 'start');
    if (s < 0) throw new RangeError('start must not be negative');
  }
  const kept: number[] = [0];
  for (const raw of [...starts].map(r3).sort((a, b) => a - b)) {
    if (raw >= dur - EPS || raw - kept[kept.length - 1] < MIN_SEG_SEC - EPS) continue;
    kept.push(raw);
  }
  // A trailing segment shorter than the minimum is absorbed by dropping its start.
  while (kept.length > 1 && dur - kept[kept.length - 1] < MIN_SEG_SEC - EPS) kept.pop();
  return kept.map((s, i) => ({
    idx: i + 1,
    startSec: s,
    endSec: i + 1 < kept.length ? kept[i + 1] : dur,
    description: '',
    descriptionEdited: false,
    stale: false,
  }));
}

/** Contiguous idx from 1 and contiguous ranges (each start follows the previous end; first start 0). */
export function renumber(segs: Seg[]): Seg[] {
  return segs.map((s, i) => ({ ...s, idx: i + 1, startSec: i === 0 ? 0 : segs[i - 1].endSec }));
}

export function mergeWithNext(segs: Seg[], idx: number): Seg[] {
  const i = find(segs, idx);
  if (i === segs.length - 1) throw new RangeError('The last segment cannot be merged with a next one');
  const merged: Seg = { ...segs[i], endSec: segs[i + 1].endSec, description: '', descriptionEdited: false, stale: true };
  return renumber([...segs.slice(0, i), merged, ...segs.slice(i + 2)]);
}

export function split(segs: Seg[], idx: number, atSec: number): Seg[] {
  finite(atSec, 'atSec');
  const i = find(segs, idx);
  const at = r3(atSec);
  const s = segs[i];
  if (at - s.startSec < MIN_SEG_SEC - EPS || s.endSec - at < MIN_SEG_SEC - EPS) {
    throw new RangeError(`Split point must leave both parts at least ${MIN_SEG_SEC}s long`);
  }
  const a = blank({ ...s, endSec: at });
  const b = blank({ ...s, startSec: at });
  return renumber([...segs.slice(0, i), a, b, ...segs.slice(i + 1)]);
}

export function setStart(segs: Seg[], idx: number, newStartSec: number, durationSec: number): Seg[] {
  finite(newStartSec, 'startSec');
  finite(durationSec, 'durationSec');
  const i = find(segs, idx);
  if (i === 0) throw new RangeError('The first segment must start at 0');
  const prev = segs[i - 1];
  const own = segs[i];
  const at = r3(newStartSec);
  if (at - prev.startSec < MIN_SEG_SEC - EPS || own.endSec - at < MIN_SEG_SEC - EPS) {
    throw new RangeError(`Start must lie within (${prev.startSec}, ${own.endSec}) leaving both segments at least ${MIN_SEG_SEC}s long`);
  }
  if (Math.abs(at - own.startSec) < EPS) return segs.map((s) => ({ ...s }));
  const out = segs.map((s) => ({ ...s }));
  out[i - 1] = { ...prev, endSec: at, stale: true };
  out[i] = { ...own, startSec: at, stale: true };
  return out;
}

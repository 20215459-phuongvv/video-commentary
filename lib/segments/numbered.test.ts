import { describe, expect, it } from 'vitest';
import { buildNumberedSegments, readsToHits } from './numbered';

describe('readsToHits (2 samples per second)', () => {
  it('a single sample is enough; the first sample of each number gives its time', () => {
    //            0     0.5   1     1.5   2     2.5   3     3.5   4
    const reads = [null, 1, 1, 1, null, 3, 3, null, 4];
    expect(readsToHits(reads, 2)).toEqual([{ n: 1, sec: 0.5 }, { n: 3, sec: 2.5 }, { n: 4, sec: 4 }]);
  });
  it('ignores repeats of an old number and decreases; skipped numbers and any jump up are accepted', () => {
    expect(readsToHits([1, 1, 2, 1, 2, 9, 3, 12], 1)).toEqual([{ n: 1, sec: 0 }, { n: 2, sec: 2 }, { n: 9, sec: 5 }, { n: 12, sec: 7 }]);
  });
});

describe('buildNumberedSegments', () => {
  it('segment 1 at 10.5, number 3 at 20.5: uses exact timestamps, intro excluded, no segment for 2', () => {
    const segs = buildNumberedSegments([{ n: 1, sec: 10.5 }, { n: 3, sec: 20.5 }], [], 40)!;
    expect(segs.map((s) => [s.idx, s.label, s.excluded, s.startSec, s.endSec])).toEqual([
      [1, null, true, 0, 10.5],
      [2, 1, false, 10.5, 20.5],
      [3, 3, false, 20.5, 40],
    ]);
  });
  it('number 1 at the very start: no intro segment', () => {
    const segs = buildNumberedSegments([{ n: 1, sec: 0 }, { n: 2, sec: 20 }], [], 40)!;
    expect(segs.map((s) => [s.label, s.excluded])).toEqual([[1, false], [2, false]]);
  });
  it('cuts argument is ignored (no snapping)', () => {
    const segs = buildNumberedSegments([{ n: 1, sec: 10.5 }, { n: 2, sec: 20.5 }], [10, 20, 30], 40)!;
    expect(segs[1].startSec).toBe(10.5); // not snapped to cut at 10
    expect(segs[2].startSec).toBe(20.5); // not snapped to cut at 20
  });
  it('returns null without numbers', () => {
    expect(buildNumberedSegments([], [], 40)).toBeNull();
  });
  it('two hits with identical timestamps: second is kept, segments still created', () => {
    const segs = buildNumberedSegments([{ n: 1, sec: 5 }, { n: 2, sec: 5.05 }], [], 40)!;
    expect(segs).not.toBeNull();
    expect(segs.length).toBe(3); // intro + 2 numbered
  });
});

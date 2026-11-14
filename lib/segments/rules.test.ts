import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { fromBoundaries, mergeWithNext, renumber, setStart, split, type Seg } from './rules';

const D = 100;
const mk = (starts: number[]) => fromBoundaries(starts, D).map((s) => ({ ...s, description: `d${s.idx}`, descriptionEdited: true }));
const base = () => mk([0, 10, 30, 60]); // 4 segs: 0-10,10-30,30-60,60-100

function invariants(segs: Seg[], duration = D) {
  expect(segs.length).toBeGreaterThan(0);
  segs.forEach((s, i) => {
    expect(s.idx).toBe(i + 1);
    expect(s.endSec - s.startSec).toBeGreaterThanOrEqual(0.1 - 1e-6);
    if (i > 0) expect(s.startSec).toBe(segs[i - 1].endSec);
  });
  expect(segs[0].startSec).toBe(0);
  expect(segs[segs.length - 1].endSec).toBe(duration);
}

describe('fromBoundaries', () => {
  it('builds contiguous segments and prepends 0', () => {
    const s = fromBoundaries([10, 30], 100);
    expect(s.map((x) => [x.idx, x.startSec, x.endSec])).toEqual([[1, 0, 10], [2, 10, 30], [3, 30, 100]]);
    expect(s[0]).toMatchObject({ description: '', descriptionEdited: false, stale: false });
  });
  it('drops starts >= duration or within 0.1s of previous', () => {
    expect(fromBoundaries([0, 5, 5.05, 100, 120], 100).map((x) => x.startSec)).toEqual([0, 5]);
  });
  it('rejects bad input', () => {
    expect(() => fromBoundaries([NaN], 100)).toThrow(RangeError);
    expect(() => fromBoundaries([-1], 100)).toThrow(RangeError);
    expect(() => fromBoundaries([0], 0)).toThrow(RangeError);
    expect(() => fromBoundaries([0], Infinity)).toThrow(RangeError);
  });
  it('first segment start is always 0', () => {
    expect(fromBoundaries([7], 50)[0].startSec).toBe(0);
    expect(fromBoundaries([], 50)).toHaveLength(1);
  });
});

describe('mergeWithNext', () => {
  it('merge of 2 and 3 renumbers 4→3', () => {
    const r = mergeWithNext(base(), 2);
    expect(r).toHaveLength(3);
    expect(r[1]).toMatchObject({ idx: 2, startSec: 10, endSec: 60 });
    expect(r[2]).toMatchObject({ idx: 3, startSec: 60, endSec: 100, description: 'd4' });
    invariants(r);
  });
  it('merge of the last segment is rejected', () => {
    expect(() => mergeWithNext(base(), 4)).toThrow(RangeError);
    expect(() => mergeWithNext(base(), 9)).toThrow(RangeError);
  });
  it('merge clears description and marks stale', () => {
    const r = mergeWithNext(base(), 1);
    expect(r[0]).toMatchObject({ description: '', descriptionEdited: false, stale: true });
    expect(r[1].stale).toBe(false);
  });
});

describe('setStart', () => {
  it('setStart 30→28 extends segment and shortens previous end to 28', () => {
    const r = setStart(base(), 3, 28, D);
    expect(r[1]).toMatchObject({ startSec: 10, endSec: 28, stale: true });
    expect(r[2]).toMatchObject({ startSec: 28, endSec: 60, stale: true, description: 'd3', descriptionEdited: true });
    expect(r[0].stale).toBe(false);
    expect(r[3].stale).toBe(false);
    invariants(r);
  });
  it('setStart before previous start throws RangeError', () => {
    expect(() => setStart(base(), 3, 5, D)).toThrow(RangeError);
    expect(() => setStart(base(), 3, 10, D)).toThrow(RangeError);
  });
  it('setStart equal to end throws', () => {
    expect(() => setStart(base(), 3, 60, D)).toThrow(RangeError);
    expect(() => setStart(base(), 3, 59.95, D)).toThrow(RangeError);
  });
  it('setStart on the first segment is rejected', () => {
    expect(() => setStart(base(), 1, 0, D)).toThrow(RangeError);
    expect(() => setStart(base(), 1, 5, D)).toThrow(RangeError);
  });
  it('rounds to milliseconds', () => {
    expect(setStart(base(), 3, 28.00049, D)[2].startSec).toBe(28);
  });
});

describe('split', () => {
  it('split creates two segments covering the original range', () => {
    const r = split(base(), 2, 20);
    expect(r).toHaveLength(5);
    expect(r[1]).toMatchObject({ idx: 2, startSec: 10, endSec: 20, description: '', descriptionEdited: false, stale: true });
    expect(r[2]).toMatchObject({ idx: 3, startSec: 20, endSec: 30, description: '', descriptionEdited: false, stale: true });
    expect(r[4]).toMatchObject({ idx: 5, description: 'd4' });
    invariants(r);
  });
  it('rejects split too close to or outside the edges', () => {
    expect(() => split(base(), 2, 10)).toThrow(RangeError);
    expect(() => split(base(), 2, 10.05)).toThrow(RangeError);
    expect(() => split(base(), 2, 29.95)).toThrow(RangeError);
    expect(() => split(base(), 2, 35)).toThrow(RangeError);
    expect(() => split(base(), 7, 35)).toThrow(RangeError);
  });
});

describe('purity', () => {
  it('does not mutate input', () => {
    const b = base();
    const snap = structuredClone(b);
    mergeWithNext(b, 2);
    split(b, 2, 20);
    setStart(b, 3, 28, D);
    renumber(b);
    expect(b).toEqual(snap);
  });
  it('renumber makes idx and ranges contiguous', () => {
    const b = base();
    const r = renumber([b[0], b[2], b[3]]);
    expect(r.map((s) => s.idx)).toEqual([1, 2, 3]);
    expect(r[1].startSec).toBe(r[0].endSec);
  });
});

describe('property', () => {
  it('ranges stay contiguous and non-overlapping after any sequence (property test with fast-check, 200 random ops)', () => {
    const op = fc.record({ kind: fc.constantFrom('merge', 'split', 'setStart'), i: fc.nat(30), x: fc.double({ min: 0, max: 1, noNaN: true }) });
    fc.assert(
      fc.property(fc.array(op, { minLength: 200, maxLength: 200 }), (ops) => {
        let segs = fromBoundaries([0, 10, 30, 60], D);
        for (const o of ops) {
          const idx = (o.i % (segs.length + 1)) + 1; // sometimes out of range
          try {
            if (o.kind === 'merge') segs = mergeWithNext(segs, idx);
            else if (o.kind === 'split') segs = split(segs, idx, o.x * D);
            else segs = setStart(segs, idx, o.x * D, D);
          } catch (e) {
            if (!(e instanceof RangeError)) throw e;
            continue;
          }
          invariants(segs);
        }
      }),
      { numRuns: 20 },
    );
  });
});

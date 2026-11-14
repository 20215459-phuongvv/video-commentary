/** Playhead time held outside React state so video ticks only re-render subscribers (the Timeline), never the segment list. */
export type Playhead = { get: () => number; set: (sec: number) => void; subscribe: (fn: () => void) => () => void };

export function createPlayhead(): Playhead {
  let value = 0;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set: (sec) => {
      if (sec === value) return;
      value = sec;
      subs.forEach((f) => f());
    },
    subscribe: (fn) => {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
}

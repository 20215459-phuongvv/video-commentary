/**
 * Returns a function that wraps async tasks so at most `limit` run simultaneously.
 * Usage:
 *   const run = pLimit(5);
 *   await Promise.all(items.map(item => run(() => process(item))));
 */
export function pLimit(limit: number) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('limit must be a positive integer');
  let active = 0;
  const queue: Array<() => void> = [];

  function next() {
    if (active >= limit || queue.length === 0) return;
    active++;
    queue.shift()!();
  }

  return function run<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queue.push(() => {
        fn().then(resolve, reject).finally(() => {
          active--;
          next();
        });
      });
      next();
    });
  };
}

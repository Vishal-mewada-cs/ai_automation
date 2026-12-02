/**
 * Creates a concurrency limiter that ensures at most `maxConcurrent` tasks run at once.
 */
export function createLimiter(maxConcurrent: number) {
  let activeCount = 0;
  const queue: Array<() => void> = [];

  const next = () => {
    if (activeCount >= maxConcurrent || queue.length === 0) return;
    activeCount++;
    const run = queue.shift()!;
    run();
  };

  return async function limit<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const execute = async () => {
        try {
          const result = await fn();
          resolve(result);
        } catch (err) {
          reject(err);
        } finally {
          activeCount--;
          next();
        }
      };

      queue.push(execute);
      next();
    });
  };
}

/**
 * Maps over `items` with at most `maxConcurrent` promises in flight simultaneously.
 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  maxConcurrent: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const limit = createLimiter(maxConcurrent);
  return Promise.all(items.map((item, idx) => limit(() => fn(item, idx))));
}

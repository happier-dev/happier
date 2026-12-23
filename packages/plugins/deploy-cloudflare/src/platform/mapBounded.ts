export async function mapBounded<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>,
  options?: Readonly<{ signal?: AbortSignal; shouldStop?: () => boolean }>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  let firstError: unknown;
  async function worker() {
    while (!failed && !options?.signal?.aborted && !options?.shouldStop?.() && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index]!);
      } catch (error) {
        if (!failed) { failed = true; firstError = error; }
        return;
      }
    }
  }
  await Promise.allSettled(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (failed) throw firstError;
  options?.signal?.throwIfAborted();
  return results;
}

export async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

type WaitOptions = {
  timeoutMs?: number;
  intervalMs?: number;
  failFast?: boolean;
  shouldRetryOnError?: (error: unknown) => boolean;
  context?: string;
};

// Most waits read a Home. 20 reads a second pass a person's limits (300 to 600
// a minute) within seconds, so a wait that lasts longer asks at waitForApi's pace.
const QUICK_WAIT_MS = 2_000;
const QUICK_INTERVAL_MS = 50;
const API_INTERVAL_MS = 500;

export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  opts?: WaitOptions,
): Promise<void> {
  const timeoutMs = opts?.timeoutMs ?? 15_000;
  const failFast = opts?.failFast === true;
  const shouldRetryOnError = opts?.shouldRetryOnError ?? (() => true);
  const contextSuffix = typeof opts?.context === 'string' && opts.context.trim().length > 0 ? ` (${opts.context.trim()})` : '';
  const startedAt = Date.now();
  let lastError: unknown = null;

  const describeError = (error: unknown): string => {
    if (error instanceof Error && error.message) return error.message;
    if (typeof error === 'string') return error;
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  };

  while (Date.now() - startedAt < timeoutMs) {
    try {
      if (await predicate()) return;
    } catch (error) {
      lastError = error;
      if (failFast || !shouldRetryOnError(error)) {
        throw error;
      }
    }
    await sleep(opts?.intervalMs
      ?? (Date.now() - startedAt < QUICK_WAIT_MS ? QUICK_INTERVAL_MS : API_INTERVAL_MS));
  }

  if (lastError) {
    throw new Error(`Timed out waiting for condition${contextSuffix}; last error: ${describeError(lastError)}`);
  }
  throw new Error(`Timed out waiting for condition${contextSuffix}`);
}

// A single read per iteration uses about 120 requests/minute, leaving room for
// the real clients on the same Account under the Machine (300/minute) and
// Session (600/minute) route limits.
export function waitForApi(
  predicate: () => boolean | Promise<boolean>,
  opts?: Omit<WaitOptions, 'intervalMs'>,
): Promise<void> {
  return waitFor(predicate, { ...opts, intervalMs: API_INTERVAL_MS });
}

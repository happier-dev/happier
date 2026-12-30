export const DEFAULT_SESSION_METADATA_WAIT_RETRY_BACKOFF_MS = 250;

export function resolveSessionMetadataWaitRetryBackoffMs(
  backoffMs: number | null | undefined,
  opts?: Readonly<{
    defaultMs?: number;
    minMs?: number;
  }>,
): number {
  const defaultMs = opts?.defaultMs ?? DEFAULT_SESSION_METADATA_WAIT_RETRY_BACKOFF_MS;
  const minMs = opts?.minMs ?? 25;
  return typeof backoffMs === 'number' && Number.isFinite(backoffMs) && backoffMs >= minMs
    ? Math.floor(backoffMs)
    : defaultMs;
}

export async function waitForSessionMetadataRetryBackoff(opts?: Readonly<{
  abortSignal?: AbortSignal;
  backoffMs?: number | null;
  defaultMs?: number;
  minMs?: number;
}>): Promise<void> {
  const backoffMs = resolveSessionMetadataWaitRetryBackoffMs(opts?.backoffMs, {
    defaultMs: opts?.defaultMs,
    minMs: opts?.minMs,
  });
  if (backoffMs <= 0 || opts?.abortSignal?.aborted) {
    return;
  }

  await new Promise<void>((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      opts?.abortSignal?.removeEventListener('abort', onAbort);
    };

    const finish = () => {
      if (done) return;
      done = true;
      cleanup();
      resolve();
    };

    const onAbort = () => finish();

    timer = setTimeout(finish, backoffMs);
    timer.unref?.();
    opts?.abortSignal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Wait for the next input or metadata change, or the incumbent preparation backoff. */
export async function waitForInputPreparationRecovery(params: Readonly<{
  waitForQueueChange: (signal: AbortSignal) => Promise<unknown>;
  waitForMetadataUpdate: (signal: AbortSignal) => Promise<boolean>;
  abortSignal: AbortSignal;
  preparationRetryDelayMs?: number;
}>): Promise<void> {
  const controller = new AbortController();
  const onAbort = () => controller.abort(params.abortSignal.reason);
  params.abortSignal.addEventListener('abort', onAbort, { once: true });
  if (params.abortSignal.aborted) controller.abort(params.abortSignal.reason);

  try {
    const preparationRetry = params.preparationRetryDelayMs === undefined ? null
      : waitForSessionMetadataRetryBackoff({
        abortSignal: controller.signal,
        backoffMs: params.preparationRetryDelayMs,
      });
    const winner = await Promise.race([
      params.waitForQueueChange(controller.signal)
        .then(() => 'queue' as const),
      params.waitForMetadataUpdate(controller.signal)
        .then(async (ok) => {
          // A closed metadata subscription must not shorten Home outage pacing.
          // Queue growth still races this wait and can wake preparation early.
          if (!ok && preparationRetry) {
            await preparationRetry;
            return 'preparation-retry' as const;
          }
          return ok ? 'metadata' as const : 'metadata-unavailable' as const;
        }),
      ...(preparationRetry ? [preparationRetry.then(() => 'preparation-retry' as const)] : []),
    ]);
    controller.abort('prompt-recovery-park-wake');
    if (winner === 'metadata-unavailable' && !params.abortSignal.aborted) {
      await waitForSessionMetadataRetryBackoff({
        abortSignal: params.abortSignal,
        backoffMs: DEFAULT_SESSION_METADATA_WAIT_RETRY_BACKOFF_MS,
      });
    }
  } finally {
    params.abortSignal.removeEventListener('abort', onAbort);
    controller.abort('prompt-recovery-park-dispose');
  }
}

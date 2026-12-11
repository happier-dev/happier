import type { DaemonState } from '@/api/types';

type DaemonApiMachineLike = {
  updateDaemonState: (
    updater: (state: DaemonState | null) => DaemonState,
    options?: Readonly<{ allowWhileQuiescing?: boolean }>,
  ) => Promise<unknown>;
  shutdown: () => Promise<void>;
};

export async function publishShutdownStateBestEffort(params: Readonly<{
  apiMachine: DaemonApiMachineLike;
  source: 'happier-app' | 'happier-cli' | 'os-signal' | 'exception';
  timeoutMs: number;
  warn: (message: string, error?: unknown) => void;
}>): Promise<void> {
  let settled = false;

  const publishPromise = params.apiMachine
    .updateDaemonState((state: DaemonState | null) => ({
      ...state,
      status: 'shutting-down',
      shutdownRequestedAt: Date.now(),
      shutdownSource: params.source,
    }), { allowWhileQuiescing: true })
    .catch((error) => {
      params.warn('[DAEMON RUN] Failed to publish shutdown daemon state before exit', error);
    })
    .finally(() => {
      settled = true;
    });

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      publishPromise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, params.timeoutMs);
        (timer as unknown as { unref?: () => void } | null)?.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!settled) {
    params.warn(`[DAEMON RUN] Shutdown daemon-state publish exceeded ${params.timeoutMs}ms; continuing teardown`);
  }

  await params.apiMachine.shutdown();
}

import type { ApiMachineClient } from '@/api/apiMachine';
import { logger } from '@/ui/logger';
import { createManagedCheckoutAccountUsePass, type ManagedCheckoutAccountUsePass } from './readManagedCheckoutAccountUse';

const CLEANUP_CONCURRENCY = 8;

async function runBounded<T>(items: readonly T[], concurrency: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    for (;;) {
      const index = nextIndex++;
      if (index >= items.length) return;
      await work(items[index]!, index);
    }
  }));
}

/** Archive updates wake cleanup; retained directory and requester custody IDs repair missed hints on reconnect. */
export function subscribeArchivedManagedCheckoutCleanup(input: Readonly<{
  onSessionArchivedStateChange: ApiMachineClient['onSessionArchivedStateChange'];
  listRetainedSessionIds(): Promise<readonly string[]>;
  /** Requester custody survives a native Session exit even when it has no managed directory record. */
  listRequesterSessionIds(): Promise<readonly string[] | null>;
  /** Reads the exact Home Session; only archived, proven managed checkouts can retire. */
  cleanup(sessionId: string, pass?: ManagedCheckoutAccountUsePass): Promise<void>;
}>): Readonly<{ reconcile(signal?: AbortSignal): Promise<Readonly<{ failedSessionIds: readonly string[] }>>; dispose(): void }> {
  const unsubscribe = input.onSessionArchivedStateChange(change => {
    if (change.archived) void input.cleanup(change.sessionId).catch(error => {
      logger.warn('[DAEMON RUN] Archived managed checkout cleanup failed', { sessionId: change.sessionId, error });
    });
  });
  return {
    async reconcile(signal) {
      const [retainedSessionIds, requesterSessionIds] = await Promise.all([
        input.listRetainedSessionIds(),
        (async (): Promise<readonly string[]> => {
          try {
            const discovered = await input.listRequesterSessionIds();
            if (discovered) return discovered;
            logger.warn('[DAEMON RUN] Archived managed checkout requester custody discovery unavailable');
            return [];
          } catch (error) {
            logger.warn('[DAEMON RUN] Archived managed checkout requester custody discovery unavailable', error);
            return [];
          }
        })(),
      ]);
      const sessionIds = [...new Set([...retainedSessionIds, ...requesterSessionIds])];
      const failedByIndex = new Array<string | undefined>(sessionIds.length);
      const pass = createManagedCheckoutAccountUsePass();
      await runBounded(sessionIds, CLEANUP_CONCURRENCY, async (sessionId, index) => {
        signal?.throwIfAborted();
        try { await input.cleanup(sessionId, pass); }
        catch { failedByIndex[index] = sessionId; }
      });
      return { failedSessionIds: failedByIndex.filter((id): id is string => id !== undefined) };
    },
    dispose: unsubscribe,
  };
}

/** An exit is only a wake; the cleanup owner checks archive and current use again. */
export function createArchivedManagedCheckoutExitRetry(cleanup: (sessionId: string) => Promise<void>): Readonly<{
  defer(sessionId: string): void;
  onSessionExit(): Promise<void>;
}> {
  const pending = new Set<string>();
  return {
    defer: sessionId => { pending.add(sessionId); },
    async onSessionExit() {
      const candidates = [...pending];
      pending.clear();
      await runBounded(candidates, CLEANUP_CONCURRENCY, async (sessionId) => {
        try { await cleanup(sessionId); }
        catch (error) {
          pending.add(sessionId);
          logger.warn('[DAEMON RUN] Archived managed checkout exit retry failed', { sessionId, error });
        }
      });
    },
  };
}

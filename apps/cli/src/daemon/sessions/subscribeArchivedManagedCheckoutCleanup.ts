import type { ApiMachineClient } from '@/api/apiMachine';
import { logger } from '@/ui/logger';

/** Archive updates wake cleanup; local retained Session ids repair missed hints on reconnect. */
export function subscribeArchivedManagedCheckoutCleanup(input: Readonly<{
  onSessionArchivedStateChange: ApiMachineClient['onSessionArchivedStateChange'];
  listRetainedSessionIds(): Promise<readonly string[]>;
  /** Reads the exact Home Session; only archived, proven managed checkouts can retire. */
  cleanup(sessionId: string): Promise<void>;
}>): Readonly<{ reconcile(signal?: AbortSignal): Promise<Readonly<{ failedSessionIds: readonly string[] }>>; dispose(): void }> {
  const unsubscribe = input.onSessionArchivedStateChange(change => {
    if (change.archived) void input.cleanup(change.sessionId).catch(error => {
      logger.warn('[DAEMON RUN] Archived managed checkout cleanup failed', { sessionId: change.sessionId, error });
    });
  });
  return {
    async reconcile(signal) {
      const retainedSessionIds = await input.listRetainedSessionIds();
      const failedSessionIds: string[] = [];
      for (const sessionId of new Set(retainedSessionIds)) {
        signal?.throwIfAborted();
        try { await input.cleanup(sessionId); }
        catch { failedSessionIds.push(sessionId); }
      }
      return { failedSessionIds };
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
      for (const sessionId of candidates) {
        try { await cleanup(sessionId); }
        catch (error) {
          pending.add(sessionId);
          logger.warn('[DAEMON RUN] Archived managed checkout exit retry failed', { sessionId, error });
        }
      }
    },
  };
}

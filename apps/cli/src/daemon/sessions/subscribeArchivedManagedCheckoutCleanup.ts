import type { ApiMachineClient } from '@/api/apiMachine';
import { logger } from '@/ui/logger';
import { createManagedCheckoutAccountUsePass, type ManagedCheckoutAccountUsePass } from './readManagedCheckoutAccountUse';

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
      const retainedSessionIds = await input.listRetainedSessionIds();
      let requesterSessionIds: readonly string[] = [];
      try {
        const discovered = await input.listRequesterSessionIds();
        if (discovered) requesterSessionIds = discovered;
        else logger.warn('[DAEMON RUN] Archived managed checkout requester custody discovery unavailable');
      } catch (error) {
        logger.warn('[DAEMON RUN] Archived managed checkout requester custody discovery unavailable', error);
      }
      const failedSessionIds: string[] = [];
      const pass = createManagedCheckoutAccountUsePass();
      for (const sessionId of new Set([...retainedSessionIds, ...requesterSessionIds])) {
        signal?.throwIfAborted();
        try { await input.cleanup(sessionId, pass); }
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

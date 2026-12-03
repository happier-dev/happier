import { setImmediate } from 'node:timers/promises';
import type { ConnectedServiceUsageSourceV1, QualifiedConnectedAccountRef } from '@happier-dev/protocol';

import { ConnectedServiceCurrentSourceHydrationConflictError } from './currentSourceHydration';

export async function activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration<
  TCoordinator extends Readonly<{
    /** The live quota path's readable accounts; startup hydration restores exactly these. */
    listStatusReadAccounts: (signal?: AbortSignal) => Promise<readonly QualifiedConnectedAccountRef[]>;
    scheduleCurrentSourceRefresh: (sources: readonly ConnectedServiceUsageSourceV1[]) => unknown;
  }>,
  TLoopHandle,
>(input: Readonly<{
  enabled: boolean;
  signal?: AbortSignal;
  isCurrent?: () => boolean;
  awaitReadiness: () => Promise<void>;
  hydrate: (input: Readonly<{ accounts: readonly QualifiedConnectedAccountRef[] }>) => Promise<Readonly<{
    refreshSources: ConnectedServiceUsageSourceV1[];
  }>>;
  createCoordinator: () => TCoordinator;
  onCoordinatorReady?: (coordinator: TCoordinator) => void;
  startLoop: (coordinator: TCoordinator) => TLoopHandle;
  onActivationError: (error: unknown) => void;
}>): Promise<
  | Readonly<{ status: 'disabled' }>
  | Readonly<{ status: 'quota_policy_disabled'; error: unknown }>
  | Readonly<{ status: 'active'; coordinator: TCoordinator; loopHandle: TLoopHandle }>
> {
  if (!input.enabled) return { status: 'disabled' };
  const assertCurrent = () => {
    if (input.signal?.aborted || input.isCurrent?.() === false) {
      throw Object.assign(new Error('Daemon is shutting down'), { code: 'daemon_shutting_down' });
    }
  };
  try {
    assertCurrent();
    const coordinator = input.createCoordinator();
    input.onCoordinatorReady?.(coordinator);
    await input.awaitReadiness();
    assertCurrent();
    const accounts = await coordinator.listStatusReadAccounts(input.signal);
    let hydration: Awaited<ReturnType<typeof input.hydrate>> | undefined;
    while (!hydration) {
      assertCurrent();
      try {
        hydration = await input.hydrate({ accounts });
      } catch (error) {
        if (!(error instanceof ConnectedServiceCurrentSourceHydrationConflictError)) throw error;
        // Retry from current Home truth while allowing daemon quiescing to run.
        await setImmediate();
      }
    }
    assertCurrent();
    coordinator.scheduleCurrentSourceRefresh(hydration.refreshSources);
    const loopHandle = input.startLoop(coordinator);
    return { status: 'active', coordinator, loopHandle };
  } catch (error) {
    input.onActivationError(error);
    return { status: 'quota_policy_disabled', error };
  }
}


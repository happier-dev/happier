import { setImmediate } from 'node:timers/promises';
import type { ConnectedServiceUsageSourceV1, QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import type { MachinePublishedQuotaAutomationStatusV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';

import { ConnectedServiceCurrentSourceHydrationConflictError } from './currentSourceHydration';

type PartialQuotaAutomationStatus = Extract<MachinePublishedQuotaAutomationStatusV1, { status: 'partial' }>;
type UnavailableQuotaAutomationStatus = Extract<MachinePublishedQuotaAutomationStatusV1, { status: 'unavailable' }>;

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
    skippedSourceReason?: PartialQuotaAutomationStatus['reason'];
  }>>;
  createCoordinator: () => TCoordinator;
  onCoordinatorReady?: (coordinator: TCoordinator) => void;
  startLoop: (coordinator: TCoordinator) => TLoopHandle;
  onActivationError: (error: unknown) => void;
}>): Promise<
  | Readonly<{ status: 'disabled' }>
  | Readonly<{ status: 'quota_policy_disabled'; error: unknown; automationStatus: UnavailableQuotaAutomationStatus }>
  | Readonly<{ status: 'active'; coordinator: TCoordinator; loopHandle: TLoopHandle; automationStatus: MachinePublishedQuotaAutomationStatusV1 | null }>
> {
  if (!input.enabled) return { status: 'disabled' };
  const assertCurrent = () => {
    if (input.signal?.aborted || input.isCurrent?.() === false) {
      throw Object.assign(new Error('Daemon is shutting down'), { code: 'daemon_shutting_down' });
    }
  };
  let reason: UnavailableQuotaAutomationStatus['reason'] = 'quota_start_failed';
  try {
    assertCurrent();
    const coordinator = input.createCoordinator();
    input.onCoordinatorReady?.(coordinator);
    reason = 'account_settings_unavailable';
    await input.awaitReadiness();
    reason = 'usage_hydration_failed';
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
    reason = 'quota_start_failed';
    coordinator.scheduleCurrentSourceRefresh(hydration.refreshSources);
    const loopHandle = input.startLoop(coordinator);
    return {
      status: 'active',
      coordinator,
      loopHandle,
      automationStatus: hydration.skippedSourceReason ? { status: 'partial', reason: hydration.skippedSourceReason } : null,
    };
  } catch (error) {
    input.onActivationError(error);
    return { status: 'quota_policy_disabled', error, automationStatus: { status: 'unavailable', reason } };
  }
}


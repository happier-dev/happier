import * as React from 'react';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { presentMachineUnreachable } from '@/components/ui/surfaces/presentMachineUnreachable';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import { readLastSeenRefreshAtMs } from '@/utils/sessions/sessionUtils';

import { useMachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { useIsMachineListSettled } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { describeMachinePresenceSummary, type MachineRuntimePresence } from '@/utils/sessions/machinePresenceLine';

// The checkout-reachability facts and their one sentence, without any rendering, so a hook or an
// opener (the Computer menu item) consumes them without loading the state components.

/** The machine a checkout lives on: reachability is a fact of the machine, not of the folder. */
export type CheckoutMachineScope = Readonly<{
  serverId: string;
  machineId: string;
  /** An attached workspace is reached through this Machine (its controller) rather than living on it. */
  workspace?: Readonly<{ kind: 'managed' }>;
  /**
   * The viewer's own saved checkout: once their Machine list has settled without the Machine, it is gone (removed, or no
   * longer shared with them). A shared Session's viewer never holds the Machine, so only a Project's own page says this.
   */
  savedCheckout?: true;
}>;

/**
 * One checkout-reachability state. When the machine a checkout lives on isn't answering, the page
 * that owns the checkout says so once, with when it was last seen and Retry
 * ({@link CheckoutReachabilityLine}); every surface beneath it (Code, Local changes, Scripts, README,
 * the Git pane) inherits that and shows a quiet {@link CheckoutUnreachableState} instead of failing
 * on its own. A surface with no announcing page above it (a Session's Files pane) says it itself,
 * once, with its own Retry.
 *
 * `unknown` reachability (the machine record isn't visible from here, e.g. a shared Session) is never
 * presented as offline.
 */
export type CheckoutReachability = Readonly<{
  unreachable: boolean;
  runtime: MachineRuntimePresence;
  machineName: string;
  /** A page above already says it; this surface only inherits. */
  announced: boolean;
  /** The checkout is an attached workspace reached through this Machine: it recovers when the Machine is back. */
  reachedThrough?: boolean;
  /** The Machine left the viewer's list: removed, or no longer shared with them. Nothing here comes back by waiting. */
  gone?: boolean;
  retry?: () => Promise<unknown>;
}>;

/**
 * The Machine a Project's checkout is read through: its own Machine, or, for an attached workspace, the controller
 * it is reached via (a managed ref has no Machine of its own). The page announces this Machine, so the surfaces
 * beneath, which read through the same scope, inherit its offline line.
 */
export function checkoutMachineScopeOfProject(ref: WorkspaceRefV1): CheckoutMachineScope {
  const { serverId, machineId, workspace } = workspaceScopeFromProject(ref, ref.rootPath);
  return { serverId, machineId, ...(workspace ? { workspace } : { savedCheckout: true }) };
}

const AnnouncedCheckoutMachine =
  React.createContext<CheckoutMachineScope | null>(null);

/** Declares that this subtree's page announces its checkout machine's reachability. */
export function CheckoutReachabilityScope(
  props: Readonly<{ scope?: CheckoutMachineScope; children: React.ReactNode }>,
) {
  const parent = useAnnouncedCheckoutMachine();
  const { serverId, machineId, savedCheckout: ownSavedCheckout } = props.scope ?? parent ?? {};
  // A pane beneath a Project's page names the same Machine and inherits what the page knows about it.
  const savedCheckout = ownSavedCheckout
    ?? (parent !== null && parent.serverId === serverId && parent.machineId === machineId ? parent.savedCheckout : undefined);
  const scope = React.useMemo(
    () => serverId !== undefined && machineId !== undefined
      ? { serverId, machineId, ...(savedCheckout ? { savedCheckout } : {}) } : null,
    [serverId, machineId, savedCheckout],
  );
  return (
    <AnnouncedCheckoutMachine.Provider value={scope}>
      {props.children}
    </AnnouncedCheckoutMachine.Provider>
  );
}

/** The checkout machine the page above announces, for a surface that only knows it sits under it. */
export function useAnnouncedCheckoutMachine(): CheckoutMachineScope | null {
  return React.useContext(AnnouncedCheckoutMachine);
}

export function useCheckoutReachabilityAnnouncement(serverId?: string, machineId?: string): boolean {
  const announced = useAnnouncedCheckoutMachine();
  return announced !== null && announced.serverId === serverId && announced.machineId === machineId;
}

export function useCheckoutReachability(
  scope: CheckoutMachineScope | null,
): CheckoutReachability {
  const presence = useMachinePresenceSummary(scope?.serverId, scope?.machineId);
  return useCheckoutReachabilityPresentation(scope, presence);
}

/** A surface already holding the selected Machine summary shares the announcement without another subscription. */
export function useCheckoutReachabilityPresentation(
  scope: CheckoutMachineScope | null,
  presence: Parameters<typeof describeMachinePresenceSummary>[0],
): CheckoutReachability {
  const { serverId, machineId } = scope ?? {};
  const parentAnnouncesMachine = useCheckoutReachabilityAnnouncement(serverId, machineId);
  const parent = useAnnouncedCheckoutMachine();
  const savedCheckout = Boolean(machineId) && (scope?.savedCheckout === true
    || (parentAnnouncesMachine && parent?.savedCheckout === true));
  const machineListSettled = useIsMachineListSettled(savedCheckout ? serverId : null);
  const gone = savedCheckout && machineListSettled && presence.machineIsKnown === false;
  const baseRuntime = React.useMemo(() => describeMachinePresenceSummary(presence), [presence]);
  const { lastSeenAt } = baseRuntime;
  const readNextRefreshAtMs = React.useCallback((nowMs: number) =>
    lastSeenAt === null ? null : readLastSeenRefreshAtMs(lastSeenAt, nowMs),
  [lastSeenAt]);
  const presented = useLayoutPresentationActive();
  const viewed = useHostActivelyViewed();
  const nowMs = useSessionListRuntimeDeadlineNowMs(readNextRefreshAtMs, presented && viewed);
  const runtime = React.useMemo(() => describeMachinePresenceSummary(presence, nowMs), [presence, nowMs]);
  const unreachable = gone || runtime.showStatus;
  // Every use of this name is inside a sentence, so a Machine still loading reads "this machine", never "Loading…".
  const machineName = presence.sentenceName ?? machineId ?? '';
  const reachedThrough = scope?.workspace?.kind === 'managed';
  const announced = unreachable && parentAnnouncesMachine;
  return React.useMemo(
    () => ({
      unreachable, machineName, announced, reachedThrough, runtime, gone,
      retry: serverId !== undefined && machineId !== undefined
        ? () => refreshMachineReachability({ serverId, machineId })
        : undefined,
    }),
    [unreachable, machineName, announced, reachedThrough, runtime, gone, serverId, machineId],
  );
}

/**
 * Presence is pushed by the machine; Retry asks the server for the machine's current state now. The one
 * Retry of every "machine isn't answering" line (a checkout's page, a Session's Work pane).
 */
export function retryMachineReachability(): Promise<unknown> {
  return refreshMachineReachability();
}

// Loaded on press: the states that offer Retry stay leaf modules without the sync engine's graph.
async function refreshMachineReachability(scope?: Pick<CheckoutMachineScope, 'serverId' | 'machineId'>): Promise<unknown> {
  const { sync } = await import('@/sync/sync');
  return scope ? sync.refreshMachines(scope) : sync.refreshMachinesThrottled({ staleMs: 0, force: true });
}

/**
 * The one sentence for an unreachable checkout Machine ("devbox is out of reach"), or a managed
 * Machine's own state ("Stopped"). It is the title of the shared state and the reason on every control
 * the Machine's absence disables, so one cause reads the same everywhere.
 */
export function describeCheckoutUnreachable(reachability: CheckoutReachability): string {
  return presentCheckoutUnreachable(reachability).cause;
}

export function presentCheckoutUnreachable({ machineName, runtime, reachedThrough, gone, retry }: CheckoutReachability): Readonly<{
  cause: string;
  lastSeen?: string;
  retry?: typeof retryMachineReachability;
}> {
  if (gone) return { cause: t('machine.notFound'), lastSeen: t('machine.notFoundReason') };
  if (reachedThrough) {
    return { cause: runtime.status === 'offline' ? t('projects.checkouts.reachedThroughOffline', { machine: machineName }) : runtime.label };
  }
  if (runtime.nextAction !== 'retry') return { cause: runtime.label };
  return {
    ...presentMachineUnreachable({ name: machineName, lastSeenAt: runtime.lastSeenAt }),
    retry: retry ?? retryMachineReachability,
  };
}

/**
 * How a checkout read with nothing to show defers to its Machine's presence (Files root, a Review diff row, the README):
 * an unreachable Machine is that one state, and a Machine whose presence has not answered yet is still loading, so
 * neither reads as the read's own failure. `attributed`: the read knows which Machine it waits for. Null: the read's
 * own result stands.
 */
export function resolveCheckoutReadPresence(
  reachability: CheckoutReachability,
  attributed: boolean,
): 'unreachable' | 'pending' | null {
  if (reachability.unreachable) return 'unreachable';
  return attributed && reachability.runtime.status === 'unknown' ? 'pending' : null;
}

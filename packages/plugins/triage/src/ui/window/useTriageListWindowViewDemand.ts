import { useEffect, useRef } from 'react';
import { TRIAGE_DATA_ACTION_EXECUTION_V1 } from '../../accountExecution.js';
import { usePluginHostReadiness, type PluginUiHostReadiness } from '@happier-dev/plugin-ui';

import type { TriageRefreshTriggerV1 } from '../../refresh/refreshEligibility.js';

type RefreshTriageListWindowV1 = (trigger: TriageRefreshTriggerV1) => Promise<void>;

/**
 * Send the named page-view demands to this mount's existing list-window owner.
 *
 * The host is the physical-lifecycle owner and supplies one public `active`
 * fact for its retained plugin surface. This adapter deliberately observes
 * that fact instead of attaching browser/AppState listeners or retaining its
 * own activity history.
 * It owns no pacing, timer, scheduler or provider call — all three live in the
 * mounted list window that receives the resulting `view` demand.
 */
export function useTriageListWindowViewDemand(
  active: boolean,
  refresh: RefreshTriageListWindowV1,
  readClientReadiness: PluginUiHostReadiness | undefined,
  readOwner: object | null,
): void {
  const ownReadiness = usePluginHostReadiness(active && readClientReadiness === undefined && Object.is(TRIAGE_DATA_ACTION_EXECUTION_V1.target, 'daemon'));
  const readiness = readClientReadiness ?? ownReadiness;
  const previous = useRef<Readonly<{
    active: boolean;
    readOwner: object | null;
    readiness: PluginUiHostReadiness;
    refresh: RefreshTriageListWindowV1;
  }> | null>(null);

  useEffect(() => {
    // A replacement facade has no owner until its subscription acquires the
    // shared window. Absence is not a new owner/admission observation.
    if (readOwner === null) return;
    const preceding = previous.current;
    const sameOwner = preceding !== null && preceding.readOwner === readOwner;
    const isReadyNow = !readiness.pending && readiness.ready !== false;
    previous.current = Object.freeze({
      active,
      readOwner,
      readiness,
      refresh,
    });

    // Host facades/callbacks may change without replacing the shared window.
    // Only its actual owner, activity, or admission facts produce new demand,
    // or a facade that was replaced while it carried this mount's read.
    const mountOrScopeChanged = !sameOwner;
    const regainedActivity = sameOwner && !preceding.active && active;
    const recoveredFromPending = sameOwner && preceding.readiness.pending;
    const recoveredFromUnready = (sameOwner && !preceding.readiness.pending && preceding.readiness.ready === false)
      || recoveredFromPending;
    const revisionAdvanced = sameOwner && readiness.revision > preceding.readiness.revision;
    const reacquire = recoveredFromUnready || revisionAdvanced;
    // A retained inactive surface must stay demand-silent. The host's active
    // fact gates both view demand and the shared owner's re-acquisition.
    // Readiness is supplied by the host, independently from public activity.
    // Hand the declared read's readiness edge to the same window/coalescing owner.
    if (!active || !isReadyNow) return;

    const owner = readOwner as Readonly<{
      getSnapshot?: () => Readonly<{
        pending?: string;
        freshness?: string;
        error?: Readonly<{ code?: string }>;
        window?: Readonly<{ lanes?: readonly Readonly<{ sourceInstanceId: string; health: Readonly<{ kind: string }> }>[] }>;
        configuredSources?: readonly Readonly<{ sourceInstanceId: string; available: boolean }>[];
        sourceCompletedAtMs?: Readonly<Partial<Record<string, number>>>;
        unreadableSources?: readonly Readonly<{ sourceInstanceId: string }>[];
      }>;
      refreshSources?: (sourceInstanceIds: readonly string[]) => Promise<void>;
    }> | null;
    const ownerSnapshot = owner?.getSnapshot?.();
    // A read that failed for its own reason is not repeated here: callbacks can change on every render.
    const facadeReplacedUnread = sameOwner && preceding.refresh !== refresh
      && ownerSnapshot?.pending === 'idle' && ownerSnapshot.error?.code === 'plugin_action_aborted';
    if (!mountOrScopeChanged && !regainedActivity && !reacquire && !facadeReplacedUnread) return;
    // Confirming ready: true after an initial pass already ran under unspecified readiness
    // (undefined -> true, never pending or ready: false) is not an outage recovery.
    const confirmedFromUnspecified = sameOwner
      && !preceding.readiness.pending
      && preceding.readiness.ready === undefined
      && readiness.ready === true;
    if (confirmedFromUnspecified && !mountOrScopeChanged && !regainedActivity && !recoveredFromUnready && ownerSnapshot !== undefined) {
      return;
    }
    const warmFreshWindow = ownerSnapshot?.window !== undefined
      && ownerSnapshot.freshness === 'fresh';
    // Returning to a warm, already-populated fresh shared window — whether on mount,
    // initial readiness settlement, transient reconnect bounce (e.g. Chrome BFCache
    // pageshow where Socket.IO briefly drops ready: false -> true), or host activity
    // regain — does not require an immediate duplicate provider rescan. Any deferred
    // machine-bound sources are already owned by `listWindowStore.setSourceMachineReadiness`.
    if (warmFreshWindow) {
      return;
    }

    // Any readiness edge while a pass is already in flight joins that pass (`view`)
    // instead of queueing a duplicate `manual` rescan.
    const ownerInFlight = ownerSnapshot?.pending !== undefined && ownerSnapshot.pending !== 'idle';

    // When a warm window is only partially stale (e.g. one secondary source failed
    // while healthy sources like GitHub already completed cleanly), retry ONLY the
    // stale/failed lanes through the store's canonical `refreshSources` owner. This
    // reuses the roster (no duplicate `listScopeUnits`), leaves healthy lanes and
    // their `sourcePasses` untouched (no downstream `readSessionLinks` burst on SPA
    // return), and still recovers any failed source automatically.
    if (
      !ownerInFlight
      && ownerSnapshot?.window !== undefined
      && ownerSnapshot.freshness === 'stale'
      && typeof owner?.refreshSources === 'function'
    ) {
      const availableSources = ownerSnapshot.configuredSources?.filter(source => source.available) ?? [];
      if (availableSources.length > 0) {
        const lanesBySource = new Map(
          (ownerSnapshot.window.lanes ?? []).map(lane => [lane.sourceInstanceId, lane] as const),
        );
        const unreadableIds = new Set(
          (ownerSnapshot.unreadableSources ?? []).map(source => source.sourceInstanceId),
        );
        const staleSourceIds = availableSources
          .filter(source => {
            const id = source.sourceInstanceId;
            if (ownerSnapshot.sourceCompletedAtMs?.[id] === undefined || unreadableIds.has(id)) return true;
            const lane = lanesBySource.get(id);
            return lane === undefined || lane.health.kind === 'failed' || lane.health.kind === 'unavailable';
          })
          .map(source => source.sourceInstanceId);
        if (staleSourceIds.length > 0 && staleSourceIds.length < availableSources.length) {
          void owner.refreshSources(staleSourceIds);
          return;
        }
      }
    }

    const trigger: TriageRefreshTriggerV1 = reacquire && !ownerInFlight
      ? 'manual'
      : 'view';
    void refresh(trigger);
  }, [active, refresh, readOwner, readiness]);
}

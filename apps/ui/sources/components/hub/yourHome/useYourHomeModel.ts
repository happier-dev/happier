import * as React from 'react';
import { isMachineReplaced } from '@happier-dev/protocol/machines/identity/canonicalMachineId';

import type { ActivityAttentionSource } from '@/activity/source/activityAttentionSourceTypes';
import { createActivitySourceAddressTable } from '@/activity/source/activitySourceSessionAddresses';
import {
  forEachActivitySummaryCandidate,
  isActivityCandidateAwaitingPerson,
  type ActivitySummaryCandidate,
} from '@/activity/source/buildActivityOverviewFromSource';
import {
  useSharedActivitySourceProjection,
  type ActivitySourceProjector,
  type ActivitySourceProjectorFactory,
} from '@/activity/source/sharedActivitySourceProjection';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionPersonalAttentionExpirationsForViewer } from '@/sync/domains/session/readState/sessionViewerAttention';
import {
  resolveDisplayMachineIdForSessionFromState,
  type SessionMachineTargetState,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { useActiveMachineFacts } from '@/sync/domains/state/storage';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';

import {
  buildYourHomeModel,
  type YourHomeModel,
  type YourHomeSessionState,
} from './yourHomeModel';

function classifyYourHomeSession(
  visited: Pick<ActivitySummaryCandidate, 'entry' | 'candidate'>,
  serverId: string,
  state: SessionMachineTargetState,
): Readonly<{ machineId: string; state: YourHomeSessionState }> | null {
  const { entry, candidate } = visited;
  if (entry.address.serverId !== serverId) return null;
  const sessionState: YourHomeSessionState | null =
    isActivityCandidateAwaitingPerson(candidate)
      ? 'need'
      : candidate.reasons.isThinking
        ? 'work'
        : entry.session.active
          ? 'idle'
          : null;
  if (!sessionState) return null;
  const machineId = resolveDisplayMachineIdForSessionFromState({
    state,
    serverId: entry.address.serverId,
    sessionId: entry.address.sessionId,
    metadata: readSessionOwnerMetadataView(entry.session),
  });
  return machineId ? { machineId, state: sessionState } : null;
}

function readYourHomeSessionBoundaryMs(
  visited: ActivitySummaryCandidate,
  nowMs: number,
): number | null {
  let nextAttentionBoundaryMs: number | null = null;
  for (const expiresAtMs of readSessionPersonalAttentionExpirationsForViewer(
    visited.entry.session,
    nowMs,
    visited.messages,
    visited.entry.presentationSource,
  )) {
    if (expiresAtMs <= nowMs) continue;
    if (nextAttentionBoundaryMs === null || expiresAtMs < nextAttentionBoundaryMs) {
      nextAttentionBoundaryMs = expiresAtMs;
    }
  }
  return nextAttentionBoundaryMs;
}

/**
 * Each machine's sessions on this Home, as the Activity summary's own walk classifies them: needs
 * you (its one "needs you" rule), working (its `isThinking`), else idle while the session is live.
 * A second projection of the one classifier, grouped by the machine the session runs on (the same
 * resolution as the machines' working counts), never a second definition of either state.
 */
export function buildYourHomeSessionStates(
  params: Readonly<{
    source: ActivityAttentionSource;
    nowMs: number;
    serverId: string;
    state: SessionMachineTargetState;
  }>,
): ReadonlyMap<string, readonly YourHomeSessionState[]> {
  const byMachine = new Map<string, YourHomeSessionState[]>();
  forEachActivitySummaryCandidate(
    { ...params, includeWarmSourceWhenNotReady: true },
    (visited) => {
      const classified = classifyYourHomeSession(visited, params.serverId, params.state);
      if (!classified) return;
      const states = byMachine.get(classified.machineId);
      if (states) states.push(classified.state);
      else byMachine.set(classified.machineId, [classified.state]);
    },
  );
  return byMachine;
}

const NO_SESSIONS: readonly YourHomeSessionState[] = Object.freeze([]);
const EMPTY_YOUR_HOME_FACTS: ReadonlyMap<string, YourHomeSessionFact> = new Map();

type YourHomeSessionFact = Readonly<{
  machineId: string;
  state: YourHomeSessionState;
  nextAttentionBoundaryMs: number | null;
}>;

type YourHomeActivity = Readonly<{
  statesByMachine: Readonly<Record<string, readonly YourHomeSessionState[]>>;
  nextAttentionBoundaryMs: number | null;
}>;

function areYourHomeSessionFactsEqual(
  left: YourHomeSessionFact,
  right: YourHomeSessionFact,
): boolean {
  return left.machineId === right.machineId
    && left.state === right.state
    && left.nextAttentionBoundaryMs === right.nextAttentionBoundaryMs;
}

const keepProjectedYourHomeActivity = (
  _previous: YourHomeActivity | undefined,
  next: YourHomeActivity,
) => next;

/**
 * Per-address incremental projector for Your Home: each Session write reclassifies only the
 * changed active-Home address(es) in one pass (computing both machine state and freshness boundary
 * together) rather than scanning the full Session corpus twice.
 */
function createYourHomeActivityProjector(
  serverId: string,
): ActivitySourceProjector<YourHomeActivity> {
  const byMachine = new Map<string, Map<string, YourHomeSessionState>>();
  const dirtyMachines = new Set<string>();
  let boundary: { ms: number | null; holders: number } = { ms: null, holders: 0 };
  let boundaryStale = false;
  let nowMs = Date.now();
  let currentState: SessionMachineTargetState = {};
  const table = createActivitySourceAddressTable<YourHomeSessionFact>({
    includeWarmSourceWhenNotReady: true,
    classify: (source, addresses) => {
      const serverAddresses = addresses.filter((address) => address.serverId === serverId);
      if (serverAddresses.length === 0) return EMPTY_YOUR_HOME_FACTS;
      const facts = new Map<string, YourHomeSessionFact>();
      forEachActivitySummaryCandidate(
        { source, nowMs, includeWarmSourceWhenNotReady: true, addresses: serverAddresses },
        (visited) => {
          const classified = classifyYourHomeSession(visited, serverId, currentState);
          if (!classified) return;
          facts.set(sessionAddressKey(visited.entry.address), {
            machineId: classified.machineId,
            state: classified.state,
            nextAttentionBoundaryMs: readYourHomeSessionBoundaryMs(visited, nowMs),
          });
        },
      );
      return facts;
    },
    isSame: areYourHomeSessionFactsEqual,
    onChange: (key, previous, next) => {
      const machineOrStateChanged =
        previous?.machineId !== next?.machineId || previous?.state !== next?.state;
      if (previous && machineOrStateChanged) {
        const machineSessions = byMachine.get(previous.machineId);
        if (machineSessions) {
          machineSessions.delete(key);
          if (machineSessions.size === 0) byMachine.delete(previous.machineId);
          dirtyMachines.add(previous.machineId);
        }
      }
      if (next && machineOrStateChanged) {
        let machineSessions = byMachine.get(next.machineId);
        if (!machineSessions) {
          machineSessions = new Map();
          byMachine.set(next.machineId, machineSessions);
        }
        machineSessions.set(key, next.state);
        dirtyMachines.add(next.machineId);
      }
      if (
        previous
        && previous.nextAttentionBoundaryMs !== null
        && previous.nextAttentionBoundaryMs === boundary.ms
      ) {
        boundary.holders -= 1;
        if (boundary.holders === 0) boundaryStale = true;
      }
      if (next) {
        const ms = next.nextAttentionBoundaryMs;
        if (ms !== null && !boundaryStale) {
          if (boundary.ms === null || ms < boundary.ms) boundary = { ms, holders: 1 };
          else if (ms === boundary.ms) boundary.holders += 1;
        }
      }
    },
  });
  let published: YourHomeActivity | undefined;
  return {
    project: ({ source, nowMs: projectedAtMs, state }) => {
      nowMs = projectedAtMs;
      currentState = state as SessionMachineTargetState;
      const changed = table.update(source, state);
      if (boundaryStale) {
        boundaryStale = false;
        boundary = { ms: null, holders: 0 };
        for (const fact of table.entries().values()) {
          const ms = fact.nextAttentionBoundaryMs;
          if (ms === null) continue;
          if (boundary.ms === null || ms < boundary.ms) boundary = { ms, holders: 1 };
          else if (ms === boundary.ms) boundary.holders += 1;
        }
      }
      if (published && !changed && published.nextAttentionBoundaryMs === boundary.ms) {
        return published;
      }
      let statesByMachine = published?.statesByMachine;
      if (!statesByMachine || dirtyMachines.size > 0) {
        const nextStates: Record<string, readonly YourHomeSessionState[]> = statesByMachine
          ? { ...statesByMachine }
          : {};
        for (const machineId of dirtyMachines) {
          const machineSessions = byMachine.get(machineId);
          if (machineSessions && machineSessions.size > 0) {
            nextStates[machineId] = [...machineSessions.values()];
          } else {
            delete nextStates[machineId];
          }
        }
        dirtyMachines.clear();
        statesByMachine = nextStates;
      }
      published = { statesByMachine, nextAttentionBoundaryMs: boundary.ms };
      return published;
    },
    observeUnchangedSource: (state) => table.observeUnchangedSource(state),
  };
}

/**
 * Each machine's session states, projected incrementally on the Activity summary's boundary clock by
 * the shared selector owner: a Session write that moves no machine's states keeps the published
 * projection, and a hidden retained surface suspends live work until presented again.
 */
function useYourHomeActivity(serverId: string, presented: boolean): YourHomeActivity {
  const createProjector = React.useMemo<ActivitySourceProjectorFactory<YourHomeActivity>>(
    () => () => createYourHomeActivityProjector(serverId),
    [serverId],
  );
  return useSharedActivitySourceProjection(createProjector, keepProjectedYourHomeActivity, {
    presented,
    changeDetection: 'identity',
  });
}

/** The active Home's machines and their sessions, on the Activity summary's boundary clock. */
export function useYourHomeModel(): YourHomeModel {
  const presented = useLayoutPresentationActive();
  const serverId = useActiveServerSnapshot().serverId;
  const { statesByMachine } = useYourHomeActivity(serverId, presented);
  const allMachines = useActiveMachineFacts();
  // A replaced identity (the same computer before a reinstall) is not a machine to show or count.
  const machines = React.useMemo(
    () => allMachines.filter((machine) => !isMachineReplaced(machine)),
    [allMachines],
  );
  const machineIds = React.useMemo(() => machines.map(machine => machine.id), [machines]);
  const presence = useMachinePresenceSummaries(serverId, machineIds);
  const names = React.useMemo(
    () => resolveMachineDisplayNames(machines),
    [machines],
  );
  const thisComputerId = useThisComputerMachineId();
  // A machine heartbeat republishes the facts list; the model keeps its identity while it reads the same.
  const published = React.useRef<YourHomeModel | undefined>(undefined);
  return React.useMemo(() => {
    published.current = retainDeep(published.current, buildYourHomeModel(
      machines.map((machine, index) => {
        const reachability = presence[index]?.reachability ?? 'unknown';
        const online = reachability === 'unknown' ? null : reachability === 'reachable';
        return {
          id: machine.id,
          name: names.get(machine.id) ?? machine.id,
          online,
          lastSeenAt: online === false ? (presence[index]?.lastSeenAt ?? null) : null,
          isThisComputer: machine.id === thisComputerId,
          sessions: statesByMachine[machine.id] ?? NO_SESSIONS,
        };
      }),
    ));
    return published.current;
  }, [machines, names, statesByMachine, thisComputerId, presence]);
}

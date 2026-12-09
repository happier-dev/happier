import * as React from 'react';

import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { areSnapshotProjectionsEquivalent } from '@/sync/domains/state/structuralSharing';
import { serverAccountScopedTeamKey } from '@/sync/domains/teams/teamAddress';
import type {
  HomeDomainFailure,
  TeamActionOutcome,
} from '@/sync/ops/teams/teamActionClient';
import {
  isTeamHomeAccountChange,
  subscribeHomeAccountChange,
  subscribeHomeCredentialChange,
} from '@/sync/runtime/orchestration/homeAccountChange';

import type { TeamSectionContext } from '../teamSectionContext';

export type TeamPlanRead<TValue> = Readonly<{
  /** The last answer the Home gave; kept through a failed refresh so the page never empties. */
  value: TValue | null;
  /** The latest read's refusal; with `value` set, the page shows its last-known numbers under a freshness line. */
  failure: HomeDomainFailure | null;
  /** When `value` was read, for "as of" on a stale page. */
  readAt: number | null;
  loading: boolean;
  reload: () => void;
}>;

type TeamPlanReadState<TValue> = Omit<TeamPlanRead<TValue>, 'reload'>;
type TeamPlanReader<TValue> = (
  params: Readonly<{
    scope: TeamSectionContext['scope'];
    address: TeamSectionContext['address'];
    signal: AbortSignal;
  }>,
) => Promise<TeamActionOutcome<TValue>>;

type SharedPlanEntry<TValue> = {
  key: string;
  serverId: string;
  scope: TeamSectionContext['scope'];
  address: TeamSectionContext['address'];
  read: TeamPlanReader<TValue>;
  state: TeamPlanReadState<TValue>;
  stale: boolean;
  settled: boolean;
  inFlight: AbortController | null;
  pendingReload: boolean;
  listeners: Set<() => void>;
  unsubscribeWake: (() => void) | null;
};

const IDLE_STATE: TeamPlanReadState<never> = Object.freeze({
  value: null,
  failure: null,
  readAt: null,
  loading: false,
});

const LOADING_STATE: TeamPlanReadState<never> = Object.freeze({
  value: null,
  failure: null,
  readAt: null,
  loading: true,
});

const entriesByReader = new WeakMap<
  TeamPlanReader<unknown>,
  Map<string, SharedPlanEntry<unknown>>
>();
const entriesByServer = new Map<string, Set<SharedPlanEntry<unknown>>>();
let credentialWatcherInstalled = false;

function ensureCredentialWatcher(): void {
  if (credentialWatcherInstalled) return;
  credentialWatcherInstalled = true;
  subscribeHomeCredentialChange((event) => {
    const serverId = resolveServerProfileScopeIdForIdentifier(event.serverId);
    const entries = entriesByServer.get(serverId);
    if (!entries) return;
    entriesByServer.delete(serverId);
    for (const entry of [...entries]) {
      entry.inFlight?.abort();
      entry.inFlight = null;
      entry.pendingReload = false;
      entry.unsubscribeWake?.();
      entry.unsubscribeWake = null;
      entriesByReader.get(entry.read)?.delete(entry.key);
      entry.settled = false;
      entry.stale = true;
      entry.state = IDLE_STATE;
      notifyEntry(entry);
    }
  });
}

function notifyEntry(entry: SharedPlanEntry<unknown>): void {
  for (const listener of [...entry.listeners]) listener();
}

function publishState<TValue>(
  entry: SharedPlanEntry<TValue>,
  next: TeamPlanReadState<TValue>,
): void {
  const prev = entry.state;
  const value =
    prev.value !== null &&
    next.value !== null &&
    areSnapshotProjectionsEquivalent(prev.value, next.value)
      ? prev.value
      : next.value;
  const failure =
    prev.failure !== null &&
    next.failure !== null &&
    areSnapshotProjectionsEquivalent(prev.failure, next.failure)
      ? prev.failure
      : next.failure;
  if (
    prev.value === value &&
    prev.failure === failure &&
    prev.loading === next.loading &&
    (prev.readAt === next.readAt || (prev.value === value && !next.loading && prev.failure === failure))
  ) {
    return;
  }
  entry.state = Object.freeze({
    value,
    failure,
    readAt: next.readAt,
    loading: next.loading,
  });
  notifyEntry(entry as SharedPlanEntry<unknown>);
}

function startSharedRead<TValue>(
  entry: SharedPlanEntry<TValue>,
  force: boolean,
): void {
  if (entry.inFlight) {
    if (force) entry.pendingReload = true;
    return;
  }
  if (!force && entry.settled && !entry.stale) return;
  const controller = new AbortController();
  entry.inFlight = controller;
  entry.stale = false;
  if (!entry.state.loading) {
    publishState(entry, { ...entry.state, loading: true });
  }
  void entry
    .read({
      scope: entry.scope,
      address: entry.address,
      signal: controller.signal,
    })
    .then(
      (outcome) => {
        if (controller.signal.aborted || entry.inFlight !== controller) return;
        entry.inFlight = null;
        entry.settled = true;
        if (outcome.kind === 'succeeded') {
          publishState(entry, {
            value: outcome.value,
            failure: null,
            readAt: Date.now(),
            loading: false,
          });
        } else {
          publishState(entry, {
            ...entry.state,
            failure: outcome.failure,
            loading: false,
          });
        }
        if (entry.pendingReload) {
          entry.pendingReload = false;
          if (entry.listeners.size > 0) startSharedRead(entry, true);
          else entry.stale = true;
        }
      },
      () => {
        if (controller.signal.aborted || entry.inFlight !== controller) return;
        entry.inFlight = null;
        entry.settled = true;
        publishState(entry, {
          ...entry.state,
          failure: { kind: 'unknown', code: null, retryable: true },
          loading: false,
        });
        if (entry.pendingReload) {
          entry.pendingReload = false;
          if (entry.listeners.size > 0) startSharedRead(entry, true);
          else entry.stale = true;
        }
      },
    );
}

function getOrCreateEntry<TValue>(
  read: TeamPlanReader<TValue>,
  scope: TeamSectionContext['scope'],
  address: TeamSectionContext['address'],
): SharedPlanEntry<TValue> {
  ensureCredentialWatcher();
  const readerKey = read as TeamPlanReader<unknown>;
  let map = entriesByReader.get(readerKey);
  if (!map) {
    map = new Map();
    entriesByReader.set(readerKey, map);
  }
  const key = serverAccountScopedTeamKey(scope, address);
  const existing = map.get(key) as SharedPlanEntry<TValue> | undefined;
  if (existing) return existing;
  const serverId = resolveServerProfileScopeIdForIdentifier(address.serverId);
  const entry: SharedPlanEntry<TValue> = {
    key,
    serverId,
    scope,
    address,
    read,
    state: LOADING_STATE,
    stale: true,
    settled: false,
    inFlight: null,
    pendingReload: false,
    listeners: new Set(),
    unsubscribeWake: null,
  };
  map.set(key, entry as SharedPlanEntry<unknown>);
  let serverSet = entriesByServer.get(serverId);
  if (!serverSet) {
    serverSet = new Set();
    entriesByServer.set(serverId, serverSet);
  }
  serverSet.add(entry as SharedPlanEntry<unknown>);
  entry.unsubscribeWake = subscribeHomeAccountChange((event) => {
    if (
      resolveServerProfileScopeIdForIdentifier(event.serverId) !== serverId ||
      !isTeamHomeAccountChange(event, address.teamId)
    ) {
      return;
    }
    entry.stale = true;
    if (entry.listeners.size > 0) startSharedRead(entry, true);
  });
  return entry;
}

/**
 * One Team plan read (seats, usage) for a Team page: coalesced per `(read, scope, address)` so concurrent and sibling
 * screens share one in-flight request and settled projection, and revalidated only when a matching Team wake arrives.
 * The last answer is kept through a failed refresh, and the Home's typed refusal is carried unchanged.
 * `enabled: false` (a viewer the Home would refuse) reads nothing and wakes on nothing.
 */
export function useTeamPlanRead<TValue>(
  context: TeamSectionContext,
  read: TeamPlanReader<TValue>,
  enabled = true,
): TeamPlanRead<TValue> {
  const scopeServerId = context.scope.serverId;
  const scopeAccountId = context.scope.accountId;
  const addressServerId = context.address.serverId;
  const teamId = context.address.teamId;

  const entry = React.useMemo(
    () =>
      enabled
        ? getOrCreateEntry(
            read,
            { serverId: scopeServerId, accountId: scopeAccountId },
            { serverId: addressServerId, teamId },
          )
        : null,
    [enabled, read, scopeServerId, scopeAccountId, addressServerId, teamId],
  );

  const subscribe = React.useCallback(
    (listener: () => void) => {
      if (!entry) return () => {};
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size === 0 && entry.inFlight) {
          entry.inFlight.abort();
          entry.inFlight = null;
          entry.pendingReload = false;
          entry.stale = true;
        }
      };
    },
    [entry],
  );

  const getSnapshot = React.useCallback(
    (): TeamPlanReadState<TValue> => (entry ? entry.state : IDLE_STATE),
    [entry],
  );

  const state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  React.useEffect(() => {
    if (!entry) return;
    startSharedRead(entry, false);
  }, [entry]);

  const reload = React.useCallback(() => {
    if (!entry) return;
    startSharedRead(entry, true);
  }, [entry]);

  return React.useMemo(() => ({ ...state, reload }), [state, reload]);
}

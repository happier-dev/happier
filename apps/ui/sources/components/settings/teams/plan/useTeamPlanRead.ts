import * as React from 'react';

import { useDestinationPresentationSignal } from '@/components/appShell/workspace/destinationInstanceContext';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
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
  /** The last answer the Home gave; kept through a failed refresh, dropped once the Home refuses the viewer. */
  value: TValue | null;
  /** The latest read's refusal; with `value` set, the page shows its last-known numbers under a freshness line. */
  failure: HomeDomainFailure | null;
  /** When `value` was read, for "as of" on a stale page. */
  readAt: number | null;
  loading: boolean;
  /** A Team wake has called this personal answer into question. */
  unconfirmed: boolean;
  reload: () => void;
  /** Shows an answer the Home just gave to this viewer's own change, on every page that reads it. */
  accept: (value: TValue) => void;
}>;

type TeamPlanReadState<TValue> = Omit<TeamPlanRead<TValue>, 'reload' | 'accept'>;
type TeamPlanReader<TValue> = ((
  params: Readonly<{
    scope: TeamSectionContext['scope'];
    address: TeamSectionContext['address'];
    signal: AbortSignal;
  }>,
) => Promise<TeamActionOutcome<TValue>>) & Readonly<{
  expiresAt?: (value: TValue) => number;
}>;

type SharedPlanEntry<TValue> = {
  key: string;
  serverId: string;
  scope: TeamSectionContext['scope'];
  address: TeamSectionContext['address'];
  read: TeamPlanReader<TValue>;
  state: TeamPlanReadState<TValue>;
  stale: boolean;
  /** The value is other people's: after a Team change it stays only once the Home has answered it again. */
  personal: boolean;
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
  unconfirmed: false,
});

const LOADING_STATE: TeamPlanReadState<never> = Object.freeze({
  value: null,
  failure: null,
  readAt: null,
  loading: true,
  unconfirmed: false,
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

/** People's numbers nobody is looking at: what the Home may just have withdrawn is not kept for the next visit. */
function forgetUnwatchedPersonalReads({ serverId, key }: Pick<SharedPlanEntry<unknown>, 'serverId' | 'key'>): void {
  for (const entry of entriesByServer.get(serverId) ?? []) {
    if (!entry.personal || entry.key !== key || entry.listeners.size > 0) continue;
    entry.stale = true;
    entry.settled = false;
    entry.state = LOADING_STATE;
  }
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
    prev.unconfirmed === next.unconfirmed &&
    (prev.readAt === next.readAt || (prev.value === value && !next.loading && prev.failure === failure))
  ) {
    return;
  }
  entry.state = Object.freeze({
    value,
    failure,
    readAt: next.readAt,
    loading: next.loading,
    unconfirmed: next.unconfirmed,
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
  if (!force && entry.settled && !entry.stale) {
    const { value } = entry.state;
    const expiresAt = value === null ? undefined : entry.read.expiresAt?.(value);
    if (expiresAt === undefined || Date.now() < expiresAt) return;
  }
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
          // An answer already on its way when the Team changed cannot confirm personal data.
          if (!entry.state.unconfirmed || !entry.pendingReload) {
            publishState(entry, {
              value: outcome.value,
              failure: null,
              readAt: Date.now(),
              loading: false,
              unconfirmed: false,
            });
          }
        } else {
          const refused = isAuthoritativeScopedSnapshotRefusalKind(outcome.failure.kind);
          if (refused) forgetUnwatchedPersonalReads(entry);
          publishState(entry, {
            ...(refused || entry.state.unconfirmed ? IDLE_STATE : entry.state),
            unconfirmed: entry.state.unconfirmed,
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
          ...(entry.state.unconfirmed ? IDLE_STATE : entry.state),
          unconfirmed: entry.state.unconfirmed,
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
  personal: boolean,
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
    personal,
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
    if (entry.listeners.size > 0) {
      if (personal) publishState(entry, { ...entry.state, loading: true, unconfirmed: true });
      startSharedRead(entry, true);
    } else {
      forgetUnwatchedPersonalReads(entry);
    }
  });
  return entry;
}

/** The current answer a Team page already holds, without asking the Home; nothing once it may have changed. */
export function peekTeamPlanRead<TValue>(
  read: TeamPlanReader<TValue>,
  scope: TeamSectionContext['scope'],
  address: TeamSectionContext['address'],
): TValue | null {
  const entry = entriesByReader.get(read as TeamPlanReader<unknown>)?.get(serverAccountScopedTeamKey(scope, address));
  return entry && !entry.stale && !entry.state.failure ? entry.state.value as TValue | null : null;
}

/**
 * One Team plan read (seats, usage) for a Team page: coalesced per `(read, scope, address)` so concurrent and sibling
 * screens share one in-flight request and settled projection. A matching Team wake revalidates the answer.
 * A reader with a Home-provided expiry also revalidates expired answers when someone visits the screen.
 * The last answer is kept through a failed refresh, and the Home's typed refusal is carried unchanged. A refusal drops
 * the answer. `personal`: the answer is other people's, who can withdraw it, so after a Team wake it is dropped unless the
 * Home answers it again.
 * `enabled: false` (a viewer the Home would refuse) reads nothing and wakes on nothing.
 */
export function useTeamPlanRead<TValue>(
  context: Pick<TeamSectionContext, 'scope' | 'address'>,
  read: TeamPlanReader<TValue>,
  enabled = true,
  personal = false,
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
            personal,
          )
        : null,
    [enabled, read, scopeServerId, scopeAccountId, addressServerId, teamId, personal],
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
        if (entry.state.unconfirmed) forgetUnwatchedPersonalReads(entry);
      };
    },
    [entry],
  );

  const getSnapshot = React.useCallback(
    (): TeamPlanReadState<TValue> => (entry ? entry.state : IDLE_STATE),
    [entry],
  );

  const state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const presentation = useDestinationPresentationSignal();
  React.useEffect(() => {
    if (!entry) return;
    if (!entry.read.expiresAt) {
      startSharedRead(entry, false);
      return;
    }
    let shown = presentation.get();
    if (shown) startSharedRead(entry, false);
    return presentation.subscribe(() => {
      const wasShown = shown;
      shown = presentation.get();
      if (shown && !wasShown) startSharedRead(entry, false);
    });
  }, [entry, presentation]);

  const reload = React.useCallback(() => {
    if (!entry) return;
    startSharedRead(entry, true);
  }, [entry]);

  const accept = React.useCallback((value: TValue) => {
    if (!entry) return;
    // A read already on its way may answer from before the change, so it is asked again.
    if (entry.inFlight) entry.pendingReload = true;
    publishState(entry, { ...entry.state, value, failure: null, readAt: Date.now() });
  }, [entry]);

  return React.useMemo(() => ({ ...state, reload, accept }), [state, reload, accept]);
}

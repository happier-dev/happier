import { CORPUS_SOURCE_INSTANCES_COLLECTION } from '../../corpus/collections/definitions.js';
import type { AccountDataSourceRecordV1 } from '../../corpus/configuration/accountDataSources.js';
import {
  projectActiveConfiguredSourceRows,
  readStoredActiveConfiguredSourceRows,
} from '../../corpus/configuration/readConfiguredSourceRows.js';
import { projectInternalTaskExactListEntryV1 } from '../../internalTasks/detailData.js';
import { internalTaskLocalRefV1, INTERNAL_TASK_SOURCE_V1 } from '../../internalTasks/identity.js';
import { sameTriageSourceIdentity } from '../../corpus/identity/components.js';
import type { JsonValue, PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import type { PluginUiEphemeralSharedScope, PluginUiHostReadiness, PluginUiDataClient } from '@happier-dev/plugin-ui';

import {
  TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1,
  TriageListEntriesResultV1Schema,
  type TriageListEntriesInputV1,
  type TriageListEntriesResultV1,
} from '../../actions/listEntriesProtocol.js';
import { reobserveTriagePostMutationRow } from '../detail/postMutationReobservation.js';
import { triageEntryRowKey, type TriageListLensV1 } from '../../projection/listWindow.js';
import { TRIAGE_TASKS_LIST_ACTION_LOCAL_ID_V1 } from '../../actions/tasksProtocol.js';
import {
  createTriageListWindowStore,
  isTriageBuiltinAccountDataSourceV1,
  type TriageListWindowSnapshotV1,
  type TriageListWindowChangeV1,
  type TriageListWindowStoreV1,
} from '../../projection/listWindowStore.js';
import type { TriageRefreshTriggerV1 } from '../../refresh/refreshEligibility.js';

/**
 * The acquisition seam for the mounted PRs & Issues window.
 *
 * The host owns the Account + plugin + immutable-generation lifetime and offers
 * that exact scope to every artifact of the generation. Triage stores its one
 * existing list-window store beneath one versioned plugin-local key. The shell
 * and Composer picker therefore share rows, continuations, pacing and
 * single-flight even though their JavaScript modules are separate realms.
 *
 * The scope supplies opaque isolation; change notifications carry the receiver
 * Account only to normalize personal versus shared Task addresses. There is no `globalThis`
 * fallback, durable corpus, second cache, or second scheduler. A renderer that
 * cannot provide the host scope stays cold at that real platform boundary.
 */

/**
 * What the window needs from a mounted surface: the ability to invoke this
 * plugin's own aggregate list Action. It is deliberately not the whole Host API
 * — nothing else about a mount takes part in assembling the window. Its object
 * identity addresses only this artifact's registration; the separate
 * host-owned scope supplies Account/plugin/generation identity.
 */
export type TriageListWindowHostV1 = Readonly<{
  executeAction(
    action: string,
    input: JsonValue,
    options?: PluginCancellationOptions,
  ): Promise<unknown>;
}>;

/** A live acquisition. Releasing is the only thing a consumer may do to it. */
export type TriageListWindowLeaseV1 = Readonly<{ release(): void }>;

type AccountDataObserver = Pick<PluginUiDataClient, 'watchAccountData'>
  & Partial<Pick<PluginUiDataClient, 'collection'>>;

type ConfiguredSourcesReadListener = (read: ReturnType<typeof readStoredActiveConfiguredSourceRows>) => void;

export type TriageDurableSourceRosterEntryV1 = Readonly<{
  sourceInstanceId: string;
  configurationRowId: string;
  configurationRevision?: number;
  source: Readonly<{ pluginId: string; localId: string }>;
  /** Built-in Account-data targets have no stored connection row to add or remove. */
  removable?: boolean;
}>;

/**
 * Compare the mounted list window's configured-source roster against durable
 * `source-instances` rows. Ignores Triage's built-in Account-data sources
 * (Personal Tasks and Reviews), which are never stored in `source-instances`.
 */
export function hasConfiguredSourceRosterChanged(
  snapshotSources: TriageListEntriesResultV1['configuredSources'],
  durableSources: readonly TriageDurableSourceRosterEntryV1[],
  options?: Readonly<{ taskScoped?: boolean }>,
): boolean {
  const durableById = new Map(
    durableSources.map(source => [source.sourceInstanceId, source] as const),
  );
  const snapshotIds = new Set(snapshotSources.map(source => source.sourceInstanceId));
  const removedOrChanged = snapshotSources.some(source => {
    if (isTriageBuiltinAccountDataSourceV1(source.source)) return false;
    const durable = durableById.get(source.sourceInstanceId);
    if (durable === undefined) return true;
    if (durable.configurationRowId !== source.configurationRowId) return true;
    if (
      durable.configurationRevision !== undefined
      && source.configurationRevision !== undefined
      && durable.configurationRevision !== source.configurationRevision
    ) {
      return true;
    }
    return false;
  });
  if (removedOrChanged) return true;
  if (options?.taskScoped === true) return false;
  return durableSources.some(source =>
    source.removable !== false
    && !isTriageBuiltinAccountDataSourceV1(source.source)
    && !snapshotIds.has(source.sourceInstanceId),
  );
}

type MountedWindow = {
  readonly shared: SharedMountedWindow;
  readonly sharedLease: Readonly<{ release(): void }>;
  readState: TriageMountedWindowReadState;
  view: TriageListWindowStoreV1;
  viewChanges: Set<() => void>;
  /** Live acquisitions in this artifact realm for this exact Host API. */
  leases: number;
};

const mountedByHost = new Map<
  TriageListWindowHostV1,
  Map<PluginUiEphemeralSharedScope, MountedWindow>
>();
const TRIAGE_LIST_WINDOW_SHARED_KEY_V1 = 'triage.list-window.v1';

export type TriageListClientReadinessV1 = PluginUiHostReadiness & Readonly<{ sourceMachine?: PluginUiHostReadiness }>;

type SharedMountedWindow = Readonly<{
  store: TriageListWindowStoreV1 & Partial<Pick<ReturnType<typeof createTriageListWindowStore>, 'readScope'>>;
  registerClient(host: TriageListWindowHostV1, readiness: TriageListClientReadinessV1 | undefined,
    data: AccountDataObserver | null, scope: PluginUiEphemeralSharedScope,
    accountDataSources?: readonly AccountDataSourceRecordV1[]): () => void;
  // Older v1 artifact producers expose only store/registerClient.
  setClientReadiness?(host: TriageListWindowHostV1, readiness: TriageListClientReadinessV1): void;
  setClientAccountDataSources?(host: TriageListWindowHostV1, accountDataSources: readonly AccountDataSourceRecordV1[]): void;
  readState?(): TriageMountedWindowReadState;
  subscribeReadiness?(listener: () => void): () => void;
  subscribeConfiguredSources?(listener: ConfiguredSourcesReadListener): () => void;
}>;

export type TriageMountedWindowReadState = Readonly<{
  snapshot: TriageListWindowSnapshotV1;
  /** No transport client has committed before the first acquisition. */
  readiness: PluginUiHostReadiness | null;
}>;

const UNSPECIFIED_READINESS: PluginUiHostReadiness = Object.freeze({ pending: false, revision: 0 });

function mountedFor(
  host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope | null,
): MountedWindow | undefined {
  const byScope = mountedByHost.get(host);
  if (scope === null || byScope === undefined) return undefined;
  return byScope.get(scope);
}

function hasOpaqueContinuation(input: TriageListEntriesInputV1): boolean {
  return (input.resume?.length ?? 0) > 0
    || (input.sources.kind === 'allConfigured' && input.sources.cursor !== undefined);
}

/**
 * What a consumer reads before its surface has acquired the window. It is a
 * frozen constant rather than a fresh object because an external-store reader
 * that returned a new value on every read would re-render forever.
 */
const UNMOUNTED_SNAPSHOT: TriageListWindowSnapshotV1 = Object.freeze({
  freshness: 'unknown',
  pending: 'idle',
  passes: 0,
  configuredSources: Object.freeze([]),
});
const UNMOUNTED_READ_STATE: TriageMountedWindowReadState = Object.freeze({
  snapshot: UNMOUNTED_SNAPSHOT, readiness: null,
});

async function readEntriesThrough(
  host: TriageListWindowHostV1,
  input: TriageListEntriesInputV1,
  options?: PluginCancellationOptions,
): Promise<TriageListEntriesResultV1> {
  const result = await host.executeAction(
    input.tasks === undefined ? TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1 : TRIAGE_TASKS_LIST_ACTION_LOCAL_ID_V1,
    input,
    options,
  );
  // The Action crosses a JSON transport, so its own published result schema —
  // not a cast — is what admits the value the window is assembled from.
  return TriageListEntriesResultV1Schema.parse(result);
}

/**
 * Acquire the generation's mounted window from one surface artifact.
 *
 * The scope's first live acquisition creates its store; later acquisitions in
 * this or another artifact join it. The caller cannot supply a value or reach
 * another scope's. A missing/refused host scope yields an inert lease and no
 * local substitute.
 */
export function acquireTriageListWindow(
  host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope | null,
  readiness: TriageListClientReadinessV1 = UNSPECIFIED_READINESS,
  data: AccountDataObserver | null = null,
  active = true,
  accountDataSources?: readonly AccountDataSourceRecordV1[],
): TriageListWindowLeaseV1 {
  if (scope === null) return Object.freeze({ release() {} });
  const byScope = mountedByHost.get(host);
  const existing = byScope?.get(scope);

  let mounted = existing;
  if (mounted === undefined) {
    const sharedLease = scope?.acquire<SharedMountedWindow>(
      TRIAGE_LIST_WINDOW_SHARED_KEY_V1,
      () => {
        const clients = new Map<TriageListWindowHostV1, { leases: number; readiness: TriageListClientReadinessV1 | null;
          data: AccountDataObserver | null; scope: PluginUiEphemeralSharedScope;
          accountDataSources: readonly AccountDataSourceRecordV1[] }>();
        const readinessListeners = new Set<() => void>();
        const configuredSourceListeners = new Set<ConfiguredSourcesReadListener>();
        let activeReadiness: TriageListClientReadinessV1 | null = null;
        let readState = UNMOUNTED_READ_STATE;
        const publishReadiness = () => {
          // Follow the exact first client the transport below uses. These are
          // shared-owner facts, not another readiness decision. Retiring the
          // final client supplies no new host observation.
          const next = clients.values().next().value;
          if (next === undefined || next.readiness === activeReadiness) return;
          activeReadiness = next.readiness;
          store.setSourceMachineReadiness(activeReadiness?.sourceMachine ?? UNSPECIFIED_READINESS);
          for (const listener of [...readinessListeners]) listener();
        };
        let executionOriginEpoch = 0;
        const store = createTriageListWindowStore({
          readEntries: async (input, options) => {
            const client = clients.keys().next().value as TriageListWindowHostV1 | undefined;
            if (client === undefined) throw new Error('No live Triage list-window client is mounted.');
            const readExecutionOriginEpoch = executionOriginEpoch;
            try {
              const result = await readEntriesThrough(client, input, options);
              if (!clients.has(client)) {
                throw new Error('The Triage list-window client retired before its read settled.');
              }
              return result;
            } catch (error) {
              // This is a safe aggregate read, not an outward mutation. If the
              // artifact carrying it retired while the Action was in flight,
              // finish the shared pass through one still-live artifact. An
              // error from a client that remains registered is authoritative
              // and is never blindly retried.
              if (clients.has(client) || options?.signal?.aborted === true) throw error;
              const replacement = clients.keys().next().value as TriageListWindowHostV1 | undefined;
              if (replacement === undefined) throw error;
              // Provider continuations are opaque to Triage and may be bound
              // to the daemon/materialization that issued them. A same-origin
              // client can finish the read, but a different origin must run
              // the replacement cycle from page one.
              if (
                executionOriginEpoch !== readExecutionOriginEpoch
                && hasOpaqueContinuation(input)
              ) throw error;
              return await readEntriesThrough(replacement, input, options);
            }
          },
          nowMs: () => Date.now(),
        });
        let observedClient: AccountDataObserver | null = null;
        let observation: AbortController | null = null;
        // Scoped strictly to the live `watchAccountData` observation so subscribers
        // share one initial/watched read and idle or watch changes always read fresh.
        let activeConfiguredSourcesRead: ReturnType<typeof readStoredActiveConfiguredSourceRows> | null = null;
        const startConfiguredSourcesRead = (
          client: AccountDataObserver,
          signal: AbortSignal,
        ): ReturnType<typeof readStoredActiveConfiguredSourceRows> | null => {
          if (typeof client.collection !== 'function') return null;
          const read = readStoredActiveConfiguredSourceRows(
            client.collection(CORPUS_SOURCE_INSTANCES_COLLECTION),
            { signal },
          );
          activeConfiguredSourcesRead = read;
          void read.catch(() => {
            if (activeConfiguredSourcesRead === read) activeConfiguredSourcesRead = null;
          });
          return read;
        };
        const observeChanges = () => {
          // Transport-only artifacts still share the window, but must not
          // suppress the live observation offered by another mounted surface.
          const next = [...clients.values()].find(client => client.data !== null)?.data ?? null;
          if (next === observedClient) return;
          observation?.abort();
          observation = null;
          activeConfiguredSourcesRead = null;
          observedClient = next;
          if (!next) return;
          const controller = new AbortController();
          observation = controller;
          void next.watchAccountData({ kind: 'collection', collectionId: CORPUS_SOURCE_INSTANCES_COLLECTION.id }, () => {
            if (controller.signal.aborted) return;
            const snapshot = store.observationSnapshot();
            if (
              (configuredSourceListeners.size > 0
                || (snapshot.window !== undefined && snapshot.configuredSourcesReady === true))
              && typeof next.collection === 'function'
            ) {
              const read = startConfiguredSourcesRead(next, controller.signal)!;
              // The shell uses the same rows for its source controls and roster
              // reconciliation. Without a shell, reconcile the retained window here.
              const listeners = [...configuredSourceListeners];
              for (const listener of listeners) listener(read);
              void read.then(records => {
                if (controller.signal.aborted) return;
                const latest = store.observationSnapshot();
                if (latest.window === undefined || latest.configuredSourcesReady !== true) {
                  // The shell can display the recovered controls, but it has no roster to reconcile
                  // against until the list window retries its initial read.
                  store.refreshObservedRoster();
                  return;
                }
                if (listeners.some(listener => configuredSourceListeners.has(listener))) return;
                const accountDataSources = [...clients.values()].find(
                  client => client.accountDataSources.length > 0,
                )?.accountDataSources ?? [];
                const result = projectActiveConfiguredSourceRows(records, { accountDataSources });
                const durableEntries: TriageDurableSourceRosterEntryV1[] = result.records.map(record => ({
                  sourceInstanceId: record.value.configured.instance.sourceInstanceId,
                  configurationRowId: record.rowId,
                  configurationRevision: record.revision,
                  source: record.value.configured.instance.source,
                  removable: !result.automaticSourceInstanceIds.includes(
                    record.value.configured.instance.sourceInstanceId,
                  ),
                }));
                if (hasConfiguredSourceRosterChanged(latest.configuredSources, durableEntries)) {
                  store.refreshObservedRoster();
                }
              }).catch(() => {
                if (controller.signal.aborted) return;
                store.refreshObservedRoster();
              });
            } else {
              store.refreshObservedRoster();
            }
          }, { signal: controller.signal }).then(watch => {
            if (controller.signal.aborted) watch.dispose();
            else controller.signal.addEventListener('abort', () => watch.dispose(), { once: true });
          }).catch((error: unknown) => {
            if (controller.signal.aborted || configuredSourceListeners.size === 0) return;
            const failedRead = Promise.reject(error);
            for (const listener of configuredSourceListeners) listener(failedRead);
          });
        };
        let taskObservation: AbortController | null = null;
        let tasksChangedWhileIdle = false;
        const internalTaskSource = () => store.observationSnapshot().configuredSources
          .find(source => sameTriageSourceIdentity(source.source, INTERNAL_TASK_SOURCE_V1));
        const readMissedTaskChanges = () => {
          if (!tasksChangedWhileIdle || clients.size === 0) return;
          tasksChangedWhileIdle = false;
          const source = internalTaskSource();
          if (source !== undefined) void store.refreshSources([source.sourceInstanceId]);
        };
        const observeTasks = (data: AccountDataObserver | null) => {
          if (!data || taskObservation !== null) return;
          const controller = new AbortController();
          taskObservation = controller;
          void data.watchAccountData({ kind: 'internalTasks' }, change => {
            if (controller.signal.aborted || (change?.kind === 'internalTasks' && change.tasks.length === 0)) return;
            const current = clients.entries().next().value;
            if (current === undefined) {
              tasksChangedWhileIdle = true;
              return;
            }
            const source = internalTaskSource();
            if (source === undefined) return;
            if (change?.kind !== 'internalTasks' || change.tasks.length > 1) {
              // Batch changes coalesce into one source refresh pass.
              void store.refreshSources([source.sourceInstanceId]);
              return;
            }
            const snapshot = store.observationSnapshot();
            const [client, { scope: clientScope }] = current;
            const task = change.tasks[0]!;
            const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(task.taskId,
              task.ownerAccountId === change.accountId ? undefined : task.ownerAccountId) };
            if (store.refreshTaskRelations(source.sourceInstanceId, entryRef)) return;
            let taskEntry: ReturnType<typeof projectInternalTaskExactListEntryV1>;
            // Leaving the page cancels this read, so its change stays unread for the next visit.
            const readSignal = observation?.signal;
            const missed = () => { tasksChangedWhileIdle = true; };
            readSignal?.addEventListener('abort', missed, { once: true });
            // The held row goes along, so a read that fails has something to keep.
            void reobserveTriagePostMutationRow(client, store.getRow(triageEntryRowKey(entryRef)) ?? { entryRef }, snapshot.window?.lanes ?? [], source.sourceInstanceId, {
              // The retained window outlives its creator's mount facade.
              // Exact reads borrow the same live client's scope as transport.
              signal: readSignal, sharedScope: clientScope,
              onExactRead: (read, observation) => {
                taskEntry = projectInternalTaskExactListEntryV1(read, observation.entryRef, observation.sourceInstanceId);
              },
              publishObservation: observation => {
                // A Task the list had not loaded comes with its job's own read. Admitted alone it would stand
                // outside that job and push another row out.
                if (store.refreshTaskRelations(source.sourceInstanceId, observation.entryRef, observation)
                  && store.getRow(triageEntryRowKey(observation.entryRef)) === null) return null;
                return store.publishObservation(observation, false, {
                  reconcileMembership: true, ...(taskEntry === undefined ? {} : { taskEntry }),
                });
              },
            }).catch(() => {
              // Keep the retained row on transport failure; explicit Refresh remains recovery.
            }).finally(() => { readSignal?.removeEventListener('abort', missed); });
          }, { signal: controller.signal }).then(watch => {
            if (controller.signal.aborted) watch.dispose();
            else controller.signal.addEventListener('abort', () => watch.dispose(), { once: true });
          }).catch(() => {
            if (taskObservation === controller) taskObservation = null;
          });
        };
        const value: SharedMountedWindow = Object.freeze({
          store,
          readState() {
            const snapshot = store.getSnapshot();
            if (readState.snapshot !== snapshot || readState.readiness !== activeReadiness) {
              readState = Object.freeze({ snapshot, readiness: activeReadiness });
            }
            return readState;
          },
          subscribeReadiness(listener) {
            readinessListeners.add(listener);
            return () => { readinessListeners.delete(listener); };
          },
          subscribeConfiguredSources(listener) {
            configuredSourceListeners.add(listener);
            if (observedClient !== null && observation !== null && !observation.signal.aborted) {
              const read = activeConfiguredSourcesRead
                ?? startConfiguredSourcesRead(observedClient, observation.signal);
              if (read !== null) listener(read);
            }
            return () => { configuredSourceListeners.delete(listener); };
          },
          setClientReadiness(client, next) {
            const current = clients.get(client);
            if (!current || current.readiness === next) return;
            current.readiness = next;
            publishReadiness();
          },
          setClientAccountDataSources(client, next) {
            const current = clients.get(client);
            if (!current || current.accountDataSources === next) return;
            current.accountDataSources = next;
          },
          registerClient(client, next, data, clientScope, clientAccountDataSources) {
            const existingClient = clients.get(client);
            clients.set(client, {
              leases: (existingClient?.leases ?? 0) + 1,
              readiness: next ?? null,
              data: data ?? null,
              scope: clientScope,
              accountDataSources: clientAccountDataSources ?? existingClient?.accountDataSources ?? [],
            });
            observeChanges();
            observeTasks(observedClient);
            readMissedTaskChanges();
            publishReadiness();
            let registered = true;
            return () => {
              if (!registered) return;
              registered = false;
              const current = clients.get(client);
              const remaining = (current?.leases ?? 1) - 1;
              if (remaining > 0 && current) current.leases = remaining;
              else clients.delete(client);
              observeChanges();
              readMissedTaskChanges();
              publishReadiness();
            };
          },
        });
        return Object.freeze({
          value,
          // The retained rows keep the Account's Task change watch while idle.
          // Changes received with no live transport only mark the Task source
          // stale. The next lease reads it once through its own transport.
          // The host retires the watch with its Account or plugin occurrence.
          retainWhenIdle: true,
          onExecutionOriginChange() {
            executionOriginEpoch += 1;
            store.replaceReadTransport();
          },
          dispose() {
            taskObservation?.abort();
            taskObservation = null;
            clients.clear();
            observeChanges();
            readinessListeners.clear();
            configuredSourceListeners.clear();
            store.dispose();
          },
        });
      },
    );
    if (sharedLease === null || sharedLease === undefined) {
      return Object.freeze({ release() {} });
    }
    mounted = {
      shared: sharedLease.value,
      sharedLease,
      readState: UNMOUNTED_READ_STATE,
      view: sharedLease.value.store.readScope?.() ?? sharedLease.value.store,
      viewChanges: new Set(),
      leases: 0,
    };
  }
  const unregisterClient = active
    ? mounted.shared.registerClient(host, readiness, data, scope, accountDataSources)
    : undefined;
  mounted.leases += 1;
  if (existing === undefined) {
    const target = byScope ?? new Map<PluginUiEphemeralSharedScope, MountedWindow>();
    target.set(scope, mounted);
    if (byScope === undefined) mountedByHost.set(host, target);
  }

  let released = false;
  return Object.freeze({
    release() {
      if (released) return;
      released = true;
      unregisterClient?.();
      mounted.leases -= 1;
      if (mounted.leases > 0) return;
      const currentByScope = mountedByHost.get(host);
      if (currentByScope?.get(scope) === mounted) currentByScope.delete(scope);
      if (currentByScope?.size === 0) mountedByHost.delete(host);
      mounted.sharedLease.release();
    },
  });
}

/** Share the mounted window's pushed configured-source read with its shell. */
export function subscribeToTriageConfiguredSources(
  host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope | null,
  listener: ConfiguredSourcesReadListener,
): (() => void) | undefined {
  return mountedFor(host, scope)?.shared.subscribeConfiguredSources?.(listener);
}

/** Observe the shared window through this artifact's lease. */
export function subscribeToTriageListWindow(
  host: TriageListWindowHostV1,
  listener: (change?: TriageListWindowChangeV1) => void,
  scope: PluginUiEphemeralSharedScope | null,
): () => void {
  const mounted = mountedFor(host, scope);
  if (mounted === undefined) return () => {};
  let unsubscribe = mounted.view.subscribe(listener);
  const changeView = () => {
    unsubscribe();
    unsubscribe = mounted.view.subscribe(listener);
    listener();
  };
  mounted.viewChanges.add(changeView);
  const unsubscribeReadiness = mounted.shared.subscribeReadiness?.(listener);
  return () => {
    mounted.viewChanges.delete(changeView);
    unsubscribe();
    unsubscribeReadiness?.();
  };
}

export function setTriageListWindowReadiness(host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope | null, readiness: TriageListClientReadinessV1): void {
  mountedFor(host, scope)?.shared.setClientReadiness?.(host, readiness);
}

export function setTriageListWindowAccountDataSources(host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope | null, accountDataSources: readonly AccountDataSourceRecordV1[]): void {
  mountedFor(host, scope)?.shared.setClientAccountDataSources?.(host, accountDataSources);
}

export function readTriageMountedWindowReadState(host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope | null): TriageMountedWindowReadState {
  const mounted = mountedFor(host, scope);
  if (mounted === undefined) return UNMOUNTED_READ_STATE;
  const readiness = mounted.shared.readState?.().readiness ?? null;
  const snapshot = mounted.view.getSnapshot();
  if (mounted.readState.snapshot !== snapshot || mounted.readState.readiness !== readiness) {
    mounted.readState = Object.freeze({ snapshot, readiness });
  }
  return mounted.readState;
}

/** The existing store also identifies windows created by older artifact realms. */
export function readTriageListWindowReadOwner(host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope | null): TriageListWindowStoreV1 | null {
  return mountedFor(host, scope)?.view ?? null;
}

export function readTriageListWindowSnapshot(
  host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope | null,
): TriageListWindowSnapshotV1 {
  return mountedFor(host, scope)?.view.getSnapshot() ?? UNMOUNTED_SNAPSHOT;
}

/**
 * Project the retained shared acquisition through a caller lens without
 * changing the shell/picker lens, paging depth, continuations, or subscribers.
 */
export function projectTriageListWindow(
  lens: TriageListLensV1,
  host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope | null,
): TriageListWindowSnapshotV1['window'] {
  const mounted = mountedFor(host, scope);
  if (mounted === undefined) return undefined;
  return mounted.view.project(lens);
}

/**
 * The only path from a surface to provider work. Pacing, single-flight and
 * last-known-good retention all stay with the store and its coordinator.
 *
 * Naming a host addresses this artifact's lease; the one shared store chooses
 * a currently registered mount client when a pass actually crosses the Action
 * boundary.
 */
export function refreshTriageListWindow(
  trigger: TriageRefreshTriggerV1,
  host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope | null,
): Promise<void> {
  return mountedFor(host, scope)?.view.refresh(trigger) ?? Promise.resolve();
}

/**
 * Append one more bounded window to the shared mount, or retry the append that
 * failed. Both artifacts consequently observe the same continuation depth.
 */
export function loadMoreTriageListWindow(
  host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope | null,
): Promise<void> {
  return mountedFor(host, scope)?.view.loadMore() ?? Promise.resolve();
}

export function setTriageListWindowLens(
  lens: TriageListLensV1,
  host: TriageListWindowHostV1,
  scope: PluginUiEphemeralSharedScope | null,
): void {
  const mounted = mountedFor(host, scope);
  if (mounted === undefined) return;
  const view = mounted.shared.store.readScope?.(lens) ?? mounted.shared.store;
  view.setLens(lens);
  if (mounted.view === view) return;
  mounted.view = view;
  for (const listener of [...mounted.viewChanges]) listener();
}

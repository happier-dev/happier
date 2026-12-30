import { createCanonicalJsonSigningInput, PluginError } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext, BackgroundServiceRunner } from '@happier-dev/plugin-sdk/background-services';
import type { DatabaseCaptureSourceV1 } from '@happier-dev/database-protocol';
import type { DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import { MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1, type HostEvents } from '@happier-dev/plugin-sdk/events';
import type { DaemonDatabase, DaemonDatabaseService, DaemonDatabaseRetentionChange, StorageTransaction } from '@happier-dev/plugin-sdk/storage';
import { resolveAnalyticsRetentionDays } from '@happier-dev/plugin-sdk/storage';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { bindLocalCapture } from './launch.js';
import { createCaptureRuntime, type CaptureRuntime } from './runtime.js';
import { captureDatabaseDefinition, type CaptureChangeKind, type CapturePublish } from './store/capture.js';
import { createClickHouseAnalyticsStore } from './analytics/clickhouseStore.js';
import { analyticsDatabaseDefinition, createSqliteAnalyticsStore } from './analytics/sqliteStore.js';
import { capturePreferenceChangeKey, type CaptureProjectScope } from './configuration.js';
import { createDatabaseFindingPublisher, selectWorktreeFindingSubjects } from './telemetry/databaseFindings.js';

export type LocalCaptureInput = Omit<Parameters<typeof bindLocalCapture>[0], 'runtime' | 'onWorktreeTracesCommitted'> & Readonly<{
 projectScope: CaptureProjectScope; ownerAccountId: string;
 worktreeSource?: Extract<DatabaseCaptureSourceV1, { kind: 'worktree' }>;
}>;
type LocalCaptureLease = Awaited<ReturnType<typeof bindLocalCapture>>;
type LocalCaptureProject = CaptureProjectScope & { ownerAccountId: string };
type LocalCaptureBinding = LocalCaptureProject & {
 partition: string;
 restartRequired?: true;
};
type PartitionListener = (partitions: readonly string[]) => void;
type CaptureSubscription = Readonly<{ kinds: readonly CaptureChangeKind[]; databaseMember?: DatabaseWorktreeTargetV1; requestEvidence?: true }>;
type CaptureListenerSelection = Omit<CaptureSubscription, 'databaseMember'> & Readonly<{ databaseMemberKey?: string }>;
type CaptureRuntimeContext = {
 signal: AbortSignal;
 services: {
  storage: { daemon: DaemonDatabaseService & Partial<StorageTransaction> };
  logger?: BackgroundServiceContext['services']['logger'];
 };
};
type CaptureRuntimeLease = { runtime: CaptureRuntime; openStorage(): Promise<DaemonDatabase>; release(): Promise<void> };
type RunningCapture = {
 openRuntime: () => Promise<CaptureRuntimeLease>;
 signal: AbortSignal;
 publishWorktreeFindings?: (input: Parameters<ReturnType<typeof createDatabaseFindingPublisher>>[0]) => void;
 leases: Map<LocalCaptureLease, LocalCaptureBinding>;
 pending: Map<Promise<LocalCaptureLease>, LocalCaptureProject & Pick<LocalCaptureInput, 'partition' | 'signal'>>;
};

/** Role demands share one writer; the local runner alone admits local listeners. */
export function createCaptureBackgroundOwner() {
 let running: RunningCapture | null = null;
 type Binding = {
  daemon: CaptureRuntimeContext['services']['storage']['daemon'];
  signal: AbortSignal;
  logger: CaptureRuntimeContext['services']['logger'];
  database?: Promise<{ database: DaemonDatabase; close(): Promise<void> }>;
 };
 let shared: { opening: Promise<CaptureRuntime>; runtime?: CaptureRuntime; bindings: Set<Binding>;
  openStorage(): Promise<DaemonDatabase> } | null = null;
 const listeners = new Map<string, Map<PartitionListener, CaptureListenerSelection | undefined>>();
 const publish: CapturePublish = (partitions, changes) => {
  const affected = new Map<PartitionListener, string[]>();
  for (const partition of partitions) {
   const changed = changes?.get(partition);
   for (const [listener, selection] of listeners.get(partition) ?? []) {
    if (!changed || !selection || changed.kinds.has('coverage') || (selection.requestEvidence && changed.requestEvidenceChanged) || selection.kinds.some(kind => {
     if (!changed.kinds.has(kind)) return false;
     const members = changed.databaseActivityMembers;
     return (kind !== 'query' && kind !== 'transaction') || selection.databaseMemberKey === undefined || !members
      || members.has(selection.databaseMemberKey);
    })) {
     const selectedPartitions = affected.get(listener);
     if (selectedPartitions) selectedPartitions.push(partition);
     else affected.set(listener, [partition]);
    }
   }
  }
  for (const [listener, selectedPartitions] of affected) listener(selectedPartitions);
 };
 const databaseDefinition = { ...captureDatabaseDefinition, onRetention(change: DaemonDatabaseRetentionChange) {
  shared?.runtime?.ingest.forgetRetainedCoverage(change.keys);
  publish(change.keys);
 } };
 const analyticsRevisions = new Map<string, number>();
 const changeRevision = (partition: string) => analyticsRevisions.get(partition) ?? 0;
 const publishAnalytics = (partition: string) => {
  analyticsRevisions.set(partition, changeRevision(partition) + 1);
  publish([partition], new Map([[partition, { kinds: new Set(['analytics']) }]]));
 };
 const analyticsDefinition = { ...analyticsDatabaseDefinition, onRetention(change: DaemonDatabaseRetentionChange) {
  for (const partition of change.keys) publishAnalytics(partition);
 } };
 const clickHouseUrl = process.env.HAPPIER_TELEMETRY_ANALYTICS_CLICKHOUSE_URL?.trim();
 const retentionDays = resolveAnalyticsRetentionDays(process.env.HAPPIER_ANALYTICS_RETENTION_DAYS);
 const clickHouse = clickHouseUrl ? createClickHouseAnalyticsStore({
  url: clickHouseUrl, publish: publishAnalytics,
  retentionDays,
 }) : undefined;
 function analyticsStore(context: CaptureRuntimeContext) {
  if (clickHouse) return { ...clickHouse, changeRevision };
  let opened: Promise<DaemonDatabase> | undefined;
  const active = () => opened ??= context.services.storage.daemon.database('analytics', {
   ...analyticsDefinition, signal: context.signal,
  }).catch((error: unknown) => { opened = undefined; throw error; });
  const database: DaemonDatabase = {
   query: async (...args) => (await active()).query(...args),
   execute: async (...args) => (await active()).execute(...args),
   transaction: async (...args) => (await active()).transaction(...args),
  };
  const store = createSqliteAnalyticsStore(database, publishAnalytics, retentionDays);
  return {
   ...store,
   changeRevision,
   async clear(partition: string) {
    if (!opened && await context.services.storage.daemon.databaseExists?.('analytics', { signal: context.signal }) === false) return;
    await store.clear(partition);
   },
   async listPartitions(prefix: string) {
    if (!opened && await context.services.storage.daemon.databaseExists?.('analytics', { signal: context.signal }) !== true) return [];
    return store.listPartitions(prefix);
   },
  };
 }
 async function acquireRuntime(context: CaptureRuntimeContext): Promise<CaptureRuntimeLease> {
  const binding: Binding = { daemon: context.services.storage.daemon, signal: context.signal, logger: context.services.logger };
  if (!shared) {
   const bindings = new Set([binding]);
   const active = () => {
    for (const selected of bindings) if (!selected.signal.aborted) return selected;
    throw new PluginError({ code: 'plugin_service_unavailable', message: 'Capture storage has no active role' });
   };
   const activeDatabase = () => {
    const selected = active();
    const options = { ...databaseDefinition, signal: selected.signal };
    return (selected.database ??= (selected.daemon.acquireDatabase
     ? selected.daemon.acquireDatabase('capture', options)
     : selected.daemon.database('capture', options).then(database => ({ database, close: async () => {} }))
    ).catch(error => {
     selected.database = undefined;
     throw error;
    })).then(lease => lease.database);
   };
   // Handles are invocation-bound. Open the selected handle on use and retain
   // standby bindings so another live invocation can take over at release.
   const database: DaemonDatabase = {
    query: async (...args) => (await activeDatabase()).query(...args),
    execute: async (...args) => (await activeDatabase()).execute(...args),
    transaction: async (...args) => (await activeDatabase()).transaction(...args),
   };
   const quotaCoverageStorage: StorageTransaction = {
    async get<T extends Parameters<StorageTransaction['set']>[1]>(...args: Parameters<StorageTransaction['get']>) {
     return await active().daemon.get?.<T>(...args) ?? null;
    },
    async set(...args) { await active().daemon.set?.(...args); },
    async delete(...args) { await active().daemon.delete?.(...args); },
   };
   shared = { opening: createCaptureRuntime({ database, normalizeStatement: createPostgresqlObservationNormalizer(), publish,
    quotaCoverageStorage,
    reportCheckpointFailure() {
     for (const selected of bindings) {
      if (!selected.signal.aborted && selected.logger) {
       selected.logger.warn('Capture quota coverage checkpoint could not be saved');
       break;
      }
     }
    },
   }), bindings, openStorage: activeDatabase };
  }
  const state = shared;
  state.bindings.add(binding);
  function detach() {
   state.bindings.delete(binding);
   if (!state.bindings.size && shared === state) shared = null;
  }
  let runtime: CaptureRuntime;
  try { runtime = state.runtime = await state.opening; }
  catch (error) {
   detach();
   await binding.database?.then(lease => lease.close());
   throw error;
  }
  let released: Promise<void> | undefined;
  return { runtime, openStorage: state.openStorage, release() {
   return released ??= (async () => {
    try { if (state.bindings.size === 1) await runtime.ingest.settled(); }
    finally {
     detach();
     await binding.database?.then(lease => lease.close());
    }
   })();
  } };
 }
 const run = async (context: CaptureRuntimeContext & { services: {
  events: { host: HostEvents; plugin?: BackgroundServiceContext['services']['events']['plugin'] };
  logger?: BackgroundServiceContext['services']['logger'];
 } }): Promise<void> => {
  if (context.signal.aborted) return;
  const { plugin } = context.services.events;
  const { logger } = context.services;
  let opening: Promise<CaptureRuntimeLease> | undefined;
  const state: RunningCapture = {
   openRuntime() {
    opening ??= acquireRuntime(context).then(lease => {
     if (plugin && logger) {
      const publishFinding = createDatabaseFindingPublisher(lease.runtime, {
       signal: context.signal, services: { events: { plugin }, logger },
      });
      state.publishWorktreeFindings = input => {
       void publishFinding(input).catch(() => {
        if (!context.signal.aborted) logger.warn('Database Capture finding delivery is unavailable');
       });
      };
     }
     return lease;
    }, error => {
     opening = undefined;
     throw error;
    });
    return opening;
   },
   signal: context.signal, leases: new Map(), pending: new Map(),
  };
  const releaseRuntime = async () => {
   const lease = await opening?.catch(() => undefined);
   await lease?.runtime.ingest.settled();
   await lease?.release();
  };
  // The host event stays subscribed while capture resources are dormant.
  running = state;
  const removal = context.services.events.host.subscribe({ eventId: MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1, scope: { kind: 'machine' } },
   async ({ payload }) => {
    if (opening) return (await opening).runtime.removeWorktree(payload.physicalRoot);
    if (await context.services.storage.daemon.databaseExists?.('capture', { signal: context.signal }) === false) return;
    const lease = await acquireRuntime(context);
    try { await lease.runtime.removeWorktree(payload.physicalRoot); }
    finally { await lease.release(); }
   });
  try {
   await new Promise<void>(resolve => {
    if (context.signal.aborted) resolve();
    else context.signal.addEventListener('abort', () => resolve(), { once: true });
   });
  } finally {
   removal.dispose();
   running = null;
   await Promise.allSettled([...state.pending.keys()]);
   const releases = await Promise.allSettled([...state.leases.keys()].map(lease => lease.stopRecording()));
   await releaseRuntime();
   const failures = releases.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
   if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Local capture cleanup failed');
  }
 };
 return {
  databaseDefinition,
  analyticsDatabaseDefinition: analyticsDefinition,
  analyticsStore,
  acquireRuntime,
  readWorktreeLaunchStatus(partition: string): { preparing?: true; restartRequired?: true } {
   const state = running;
   if (!state) return {};
   const status: { preparing?: true; restartRequired?: true } = {};
   for (const binding of state.pending.values()) {
    if (binding.partition === partition && !binding.signal.aborted) {
     status.preparing = true;
     break;
    }
   }
   for (const binding of state.leases.values()) {
    if (binding.partition === partition && binding.restartRequired) {
     status.restartRequired = true;
     break;
    }
   }
   return status;
  },
  publishCapturePreferenceChange(scope: CaptureProjectScope, accountId: string): void {
   publish([capturePreferenceChangeKey(scope, accountId)]);
  },
  /** Stops only the requesting Account's own recordings of this project. */
  async stopProjectCapture(scope: CaptureProjectScope, ownerAccountId: string): Promise<void> {
   const state = running;
   if (!state) return;
   const matches = (selected: LocalCaptureProject) => selected.ownerAccountId === ownerAccountId && selected.serverId === scope.serverId
    && selected.machineId === scope.machineId && selected.projectId === scope.projectId;
   await Promise.allSettled([...state.pending].filter(([, selected]) => matches(selected)).map(([acquisition]) => acquisition));
   const changed = new Set<string>();
   await Promise.all([...state.leases].filter(([, selected]) => matches(selected)).map(async ([lease, selected]) => {
    await lease.stopRecording();
    if (selected.restartRequired || (lease.endpoint === undefined && Object.keys(lease.replacements).length === 0)) return;
    selected.restartRequired = true;
    if (state.leases.has(lease)) changed.add(selected.partition);
   }));
   if (running === state && changed.size > 0) publish([...changed]);
  },
  run: run satisfies BackgroundServiceRunner,
  readRuntime(): CaptureRuntime | null { return shared?.runtime ?? null; },
  subscribe(partitions: readonly string[], listener: PartitionListener, selection?: CaptureSubscription): () => void {
   const scope = selection && { kinds: selection.kinds, requestEvidence: selection.requestEvidence,
    databaseMemberKey: selection.databaseMember && createCanonicalJsonSigningInput(selection.databaseMember) };
   for (const partition of partitions) {
    const selected = listeners.get(partition) ?? new Map();
    listeners.set(partition, selected);
    selected.set(listener, scope);
   }
   return () => {
    for (const partition of partitions) {
     const selected = listeners.get(partition);
     if (selected?.delete(listener) && !selected.size) listeners.delete(partition);
    }
   };
  },
  async acquireLocalCapture(input: LocalCaptureInput): Promise<LocalCaptureLease> {
   const state = running;
   if (!state || state.signal.aborted) throw new PluginError({ code: 'plugin_service_unavailable', message: 'Local database capture is not running' });
   const { worktreeSource, partition } = input;
   const preparesRecording = input.enabled && !input.signal.aborted && (input.urls.length > 0 || input.otlpPort !== undefined);
   const acquisition = state.openRuntime().then(({ runtime }) => {
    // Binding a relay is enough for the service to start. Reads and ingestion
    // use the same lazy database handle and report its typed refusal on use.
    const publishFindings = state.publishWorktreeFindings;
    return bindLocalCapture({ ...input, runtime,
     ...(publishFindings && worktreeSource && { onWorktreeTracesCommitted(traceIds, subjects) {
      const { serverId, machineId } = worktreeSource;
      publishFindings({ source: worktreeSource, sourceScope: { serverId, machineId }, partition, traceIds,
       selectSubjects: trace => selectWorktreeFindingSubjects(trace, subjects),
      });
     } }),
    });
   }).then(bound => {
    const binding: LocalCaptureBinding = { ...input.projectScope, ownerAccountId: input.ownerAccountId, partition: input.partition };
    const lease: LocalCaptureLease = { ...bound, async release() {
     try { await bound.release(); } finally {
      if (state.leases.delete(lease) && binding.restartRequired && running === state) publish([binding.partition]);
     }
    } };
    state.leases.set(lease, binding);
    return lease;
   });
   if (preparesRecording) {
    state.pending.set(acquisition, { ...input.projectScope, ownerAccountId: input.ownerAccountId, partition: input.partition, signal: input.signal });
    const settled = () => state.pending.delete(acquisition);
    void acquisition.then(settled, settled);
   }
   return await acquisition;
  },
 };
}

export const localCaptureBackground = createCaptureBackgroundOwner();

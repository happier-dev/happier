import { logger } from '@/ui/logger';
import { extname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { AgentExternalSessionSource } from '@happier-dev/plugin-sdk/sessions/external';
import type { MemorySettingsV1 } from '@happier-dev/protocol/memory/memorySettings';
import { configuration } from '@/configuration';
import { fetchAccountProfile } from '@/api/accountProfile';
import type { StoredCredentials } from '@/persistence';
import { subscribeActiveAccountConfiguredExternalSessionSourceRevision } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { readConfiguredExternalSessionSettings, subscribeConfiguredExternalSessionSettings } from '@/session/external/configuredSourceSettings';
import type { NativeUsageSourceBoundary, discoverNativeUsageSourceMetadata as DiscoverNativeUsageSourceMetadata } from '@/usage/collector/nativeUsageSourceDiscovery';
import type { createExternalSessionObservationDaemonProjection } from '@/api/session/external/leases/createExternalSessionObservationDaemonProjection';

export type MemoryExternalObservation = Pick<ReturnType<typeof createExternalSessionObservationDaemonProjection>, 'registerAccountingSource'>;
type ObservationDemand = Awaited<ReturnType<MemoryExternalObservation['registerAccountingSource']>>;

/** Daemon-admitted topology only: executable readers and watch handles never cross. */
export type MemoryExternalTranscriptSourceDescriptor = Readonly<{
  agentId: string;
  sourceKey: string;
  source: AgentExternalSessionSource;
  occurrenceId: string;
  observation?: Readonly<{ id: string; changedFiles?: readonly string[] }>;
}>;

export type MemoryExternalTranscriptSourceChange = Readonly<{
  agentId: string;
  sourceKey: string;
  refreshSources: boolean;
  changedNativeSessionIds?: readonly string[];
}>;

export type MemoryExternalTranscriptSourcesSnapshot = Readonly<{
  sources: readonly MemoryExternalTranscriptSourceDescriptor[];
  configuredSourceKeys: readonly string[];
  changes: readonly MemoryExternalTranscriptSourceChange[];
}>;

/** Configured topology and executable source readiness have distinct authority. */
export async function discoverMemoryExternalTranscriptSources(input: Omit<Parameters<typeof DiscoverNativeUsageSourceMetadata>[0], 'resolveBoundary'> & Readonly<{
  resolveBoundary(agentId: string): Promise<NativeUsageSourceBoundary | null>;
}>) {
  const [{ discoverNativeUsageSourceMetadata }, {
    materializeConfiguredExternalSessionSourceCandidates, resolveConfiguredExternalSessionSourceAtAdmission,
  }] = await Promise.all([import('@/usage/collector/nativeUsageSourceDiscovery'), import('@/session/external/configuredSourceMaterializer')]);
  const activeCandidates = materializeConfiguredExternalSessionSourceCandidates(input)
    .filter(candidate => !candidate.refusal);
  const boundaryByAgentId = new Map<string, Promise<NativeUsageSourceBoundary | null>>();
  const resolveBoundaryCached = (agentId: string) => {
    let pending = boundaryByAgentId.get(agentId);
    if (!pending) {
      pending = input.resolveBoundary(agentId).catch(() => null);
      boundaryByAgentId.set(agentId, pending);
    }
    return pending;
  };
  const [admittedKeys, descriptors] = await Promise.all([
    Promise.all(activeCandidates.map(async (candidate) => {
      const boundary = await resolveBoundaryCached(candidate.agentId);
      const admitted = await resolveConfiguredExternalSessionSourceAtAdmission({ ...input,
        agentId: candidate.agentId, source: candidate.source, catalogEntry: boundary?.catalogEntry ?? null });
      return admitted.ok ? JSON.stringify([candidate.agentId, admitted.sourceKey]) : null;
    })),
    discoverNativeUsageSourceMetadata({ ...input, includeAccountingSource: false }),
  ]);
  const configuredSourceKeys = new Set<string>();
  for (const key of admittedKeys) {
    if (key !== null) configuredSourceKeys.add(key);
  }
  return { descriptors, configuredSourceKeys };
}

/**
 * A new conversation arrives as one new file, which the shared observation names without calling it a
 * change of structure: Agents also write tool output and temporary files beside their transcripts.
 * Only a file of a known transcript kind is a conversation Memory has not listed, and it asks once:
 * `asked` outlives the observation that is replaced when the source is listed again.
 */
function createNewTranscriptCheck(listed: readonly string[] | undefined, asked: Set<string>): (changedFile: string | undefined) => boolean {
  const known = new Set(listed);
  // The listed files are the ones the Agent counts its usage from; its conversations can be kept elsewhere.
  const kinds = new Set(['.jsonl', ...(listed ?? []).map(file => extname(file))]);
  return changedFile => {
    if (!changedFile || known.has(changedFile) || asked.has(changedFile) || !kinds.has(extname(changedFile))) return false;
    asked.add(changedFile);
    return true;
  };
}

/** One database, with its write-ahead log, holds all conversations of an Agent. */
const isConversationDatabase = (file: string | undefined): boolean => file !== undefined && /\.(?:db|sqlite3?|vscdb)(?:-wal)?$/iu.test(file);

/** Shared daemon observation survives each finite indexer lifetime. */
export function createMemoryExternalTranscriptObservation(input: Readonly<{
  credentials: StoredCredentials;
  onChange(refreshSources: boolean, cause?: 'registry'): void;
}>) {
  let observation: MemoryExternalObservation | null = null;
  let records: readonly Readonly<{ descriptor: Omit<MemoryExternalTranscriptSourceDescriptor, 'observation'>; demand: ObservationDemand | null }>[] = [];
  let configuredSourceKeys: readonly string[] = [];
  const changes = new Map<string, MemoryExternalTranscriptSourceChange>();
  // Native incremental readers key their filesystem preparation by this
  // incumbent observation lifetime. Carry its identity, never its AbortSignal.
  const observationIds = new WeakMap<AbortSignal, string>();
  const pendingObservations = new WeakMap<ObservationDemand, ReturnType<ObservationDemand['readObservation']>>();
  let nextObservationId = 0;
  const askedTranscripts = new Map<string, Set<string>>();
  const databaseChanges = new Map<string, ReturnType<typeof setTimeout>>();
  let refreshAllSources = true;
  let stopped = false;
  let unsubscribeRegistry: (() => void) | null = null;
  let unsubscribeAccountSources: (() => void) | null = null;
  const lifetime = new AbortController();

  const changed = (change: MemoryExternalTranscriptSourceChange, rediscover = change.refreshSources) => {
    const key = JSON.stringify([change.agentId, change.sourceKey]);
    const prior = changes.get(key);
    changes.set(key, { ...change, refreshSources: change.refreshSources || prior?.refreshSources === true,
      ...(prior && (!prior.changedNativeSessionIds || !change.changedNativeSessionIds)
        ? { changedNativeSessionIds: undefined }
        : change.changedNativeSessionIds ? { changedNativeSessionIds: [...new Set([...(prior?.changedNativeSessionIds ?? []), ...change.changedNativeSessionIds])] } : {}) });
    input.onChange(rediscover);
  };

  /**
   * A database does not say which conversation was written, so the Agent's list is read again. An Agent
   * at work writes many times a second: the list is read at Memory's own pace, once for all writes until then.
   */
  const databaseChanged = (change: MemoryExternalTranscriptSourceChange, delayMs: number) => {
    const key = JSON.stringify([change.agentId, change.sourceKey]);
    if (databaseChanges.has(key)) return;
    const timer = setTimeout(() => {
      databaseChanges.delete(key);
      changed(change, false);
    }, delayMs);
    timer.unref?.();
    databaseChanges.set(key, timer);
  };

  const release = async () => {
    const prior = records;
    for (const timer of databaseChanges.values()) clearTimeout(timer);
    databaseChanges.clear();
    records = [];
    configuredSourceKeys = [];
    askedTranscripts.clear();
    changes.clear();
    refreshAllSources = true;
    await Promise.all(prior.map(record => record.demand?.dispose()));
  };

  const stopWatching = () => {
    unsubscribeAccountSources?.();
    unsubscribeAccountSources = null;
    unsubscribeRegistry?.();
    unsubscribeRegistry = null;
  };

  const watchRegistry = async () => {
    if (unsubscribeRegistry) return;
    const { pluginReloadController } = await import('@/plugins/runtime/reload/singleton');
    unsubscribeRegistry = pluginReloadController.subscribe(() => {
      refreshAllSources = true;
      for (const { descriptor } of records) changed({ agentId: descriptor.agentId, sourceKey: descriptor.sourceKey, refreshSources: true });
      input.onChange(true, 'registry');
    });
  };

  // Declaration subscriptions follow native selection, independently of the
  // shorter filesystem-observation and finite indexer lifetimes.
  const configure = async (settings: MemorySettingsV1, previous: MemorySettingsV1, registryChanged = false) => {
    const selectedIds = (value: MemorySettingsV1) => value.enabled && value.conversationSearch.indexExternal.enabled
      ? value.conversationSearch.indexExternal.agents : [];
    const selected = selectedIds(settings);
    const prior = selectedIds(previous);
    if (!registryChanged && selected.length === prior.length && selected.every(id => prior.includes(id))) return;
    refreshAllSources = true;
    unsubscribeAccountSources?.();
    unsubscribeAccountSources = null;
    if (stopped || selected.length === 0) {
      stopWatching();
      return;
    }
    await watchRegistry();
    const { acquireAuthoritativePluginRuntimeRegistryLease, tryAcquireAuthoritativePluginRuntimeRegistryLease } = await import('@/plugins/runtime/reload/runtimeLease');
    const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
    if (!lease) return;
    try {
      const agents = lease.registry.contributes.agents.filter(agent => selected.includes(agent.id));
      const declarations = agents.flatMap(agent => agent.richDefinition?.definition.surfaces?.externalSession?.sources ?? []);
      if (declarations.length === 0) return;
      const onChange = () => { refreshAllSources = true; input.onChange(true); };
      const pluginSettings = subscribeConfiguredExternalSessionSettings({
        readAgents: () => agents,
        async readSettings(signal) {
          const current = await acquireAuthoritativePluginRuntimeRegistryLease({ signal });
          try {
            const currentAgents = current.registry.contributes.agents.filter(agent => selected.includes(agent.id));
            return await readConfiguredExternalSessionSettings({ agents: currentAgents, registry: current.registry, signal });
          } finally { await current.release(); }
        },
        onChange,
      });
      const unsubscribeLegacy = subscribeActiveAccountConfiguredExternalSessionSourceRevision(
        pluginSettings.noteSourcesChanged, declarations, configuration.activeServerId, true,
      );
      unsubscribeAccountSources = () => { unsubscribeLegacy(); pluginSettings.dispose(); };
      try {
        pluginSettings.observe(await readConfiguredExternalSessionSettings({ agents, registry: lease.registry, signal: lifetime.signal }));
      } catch (error) {
        lifetime.signal.throwIfAborted();
        // The Home can be away while this Machine starts. Memory and its search do not wait for
        // it: the subscription above reads these settings again when the Home is back.
        logger.warn('[memoryWorker] Settings of external conversation sources could not be read; Memory starts without them', {
          message: error instanceof Error ? error.message : String(error) });
      }
    } finally { await lease.release(); }
  };

  const acquire = async (agentId: string): Promise<NativeUsageSourceBoundary | null> => {
    const [{ readRegistryCatalogHook }, { acquireAuthoritativePluginRuntimeRegistryLease }] = await Promise.all([
      import('@/agent/catalog/runtimeEntry'), import('@/plugins/runtime/reload/runtimeLease'),
    ]);
    const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
    try {
      const catalogEntry = await readRegistryCatalogHook(lease.registry, agentId, entry => entry);
      const runtime = lease.registry.agentRuntimesByAgentId.get(agentId);
      return runtime?.externalSessions && runtime.isCurrent() && !runtime.retirementSignal.aborted
        ? { catalogEntry, externalSessions: runtime.externalSessions, occurrenceId: runtime.occurrenceId,
          retirementSignal: runtime.retirementSignal, isCurrent: runtime.isCurrent } : null;
    } finally { await lease.release(); }
  };

  const refresh = async (settings: MemorySettingsV1, signal: AbortSignal) => {
    if (stopped || !settings.enabled || !settings.conversationSearch.indexExternal.enabled
      || settings.conversationSearch.indexExternal.agents.length === 0) {
      stopWatching();
      await release();
      return;
    }
    if (!observation) { await release(); return; }
    const operationSignal = AbortSignal.any([signal, lifetime.signal]);
    await watchRegistry();
    const [{ acquireAuthoritativePluginRuntimeRegistryLease }, { configuredExternalSessionSourcesUseConnectedProfiles },
      { resolveNativeUsageSourceMetadata }] = await Promise.all([
      import('@/plugins/runtime/reload/runtimeLease'), import('@/session/external/configuredSourceMaterializer'),
      import('@/usage/collector/nativeUsageSourceDiscovery'),
    ]);
    const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
    const selected = lease.registry.contributes.agents.filter(agent => settings.conversationSearch.indexExternal.agents.includes(agent.id));
    const configuredSettings = await readConfiguredExternalSessionSettings({ agents: selected, registry: lease.registry, signal: operationSignal })
      .finally(() => lease.release());
    const account = configuredExternalSessionSourcesUseConnectedProfiles(selected)
      ? await fetchAccountProfile({ token: input.credentials.token, signal: operationSignal }) : { connectedServicesV2: [] };
    const fullRefresh = refreshAllSources;
    refreshAllSources = false;
    // Observation hints already name the invalidated source. Unscoped
    // discovery (initial, explicit, settings or registry) stays full.
    const scopedRefresh = !fullRefresh && changes.size > 0;
    const invalidatedSources = new Set([...changes].filter(([, change]) => change.refreshSources).map(([key]) => key));
    const prior = new Set(records);
    const retained = new Map(records.map(record => [JSON.stringify([record.descriptor.agentId, record.descriptor.sourceKey]), record]));
    const next: typeof records[number][] = [];
    const createdDemands: ObservationDemand[] = [];
    try {
      const { descriptors, configuredSourceKeys: nextConfiguredSourceKeys } = await discoverMemoryExternalTranscriptSources({ agents: selected, account,
        configuredSettings,
        activeServerId: configuration.activeServerId, activeServerDir: configuration.activeServerDir,
        resolveBoundary: acquire, signal: operationSignal });
      operationSignal.throwIfAborted();
      const refreshController = new AbortController();
      const onOperationAbort = () => refreshController.abort(operationSignal.reason);
      if (operationSignal.aborted) {
        refreshController.abort(operationSignal.reason);
      } else {
        operationSignal.addEventListener('abort', onOperationAbort, { once: true });
      }
      const boundaryByAgentId = new Map<string, Promise<NativeUsageSourceBoundary | null>>();
      const acquireCached = (agentId: string) => {
        let pending = boundaryByAgentId.get(agentId);
        if (!pending) {
          pending = acquire(agentId);
          boundaryByAgentId.set(agentId, pending);
        }
        return pending;
      };
      const activeObservation = observation;
      let settled: PromiseSettledResult<typeof records[number] | null>[];
      try {
        settled = await Promise.allSettled(descriptors.map(async (descriptor) => {
          try {
            const agentId = selected.find(agent => agent.identity?.pluginId === descriptor.agent.pluginId
              && agent.identity.localId === descriptor.agent.localId)?.id;
            if (!agentId) return null;
            const boundary = await acquireCached(agentId);
            if (!boundary) return null;
            const sourceKey = descriptor.configuredSourceKey ?? descriptor.sourceKey;
            const key = JSON.stringify([agentId, sourceKey]);
            const previous = retained.get(key);
            if (scopedRefresh && !invalidatedSources.has(key) && previous
              && previous.descriptor.occurrenceId === boundary.occurrenceId
              && isDeepStrictEqual(previous.descriptor.source, descriptor.source)) {
              return previous;
            }
            refreshController.signal.throwIfAborted();
            const resolved = await resolveNativeUsageSourceMetadata({ agents: selected, agentId,
              source: descriptor.source, boundary, activeServerDir: configuration.activeServerDir, signal: refreshController.signal });
            refreshController.signal.throwIfAborted();
            if (!resolved.ok) return null;
            const { descriptor: admittedSource, metadata } = resolved.value;
            const sourceObservation = metadata.accountingSource;
            const asked = askedTranscripts.get(key) ?? new Set<string>();
            askedTranscripts.set(key, asked);
            const isNewTranscript = createNewTranscriptCheck(sourceObservation?.watchFileChanges?.files, asked);
            // A server reports only its own conversations. The store it shares with the Agent's other
            // windows reports all of them, so Memory follows that where the Agent names it.
            const sharedStore = sourceObservation?.changeObservation === 'observe_resource' && sourceObservation.watchFileChanges !== undefined;
            const registering = sourceObservation ? activeObservation.registerAccountingSource({
              resource: { pluginId: descriptor.agent.pluginId, agentLocalId: descriptor.agent.localId,
                occurrenceId: boundary.occurrenceId, resourceKey: sharedStore ? `${sourceObservation.resourceKey}:store` : sourceObservation.resourceKey,
                retirementSignal: AbortSignal.any([lifetime.signal, boundary.retirementSignal]) },
              source: admittedSource.source, changeObservation: sharedStore ? 'watch_file_changes' : sourceObservation.changeObservation,
              ...(sourceObservation.watchFileChanges ? { watchFileChanges: sourceObservation.watchFileChanges } : {}),
              onChange: ({ reason, changedFile, changedNativeSessionIds }) => {
                if (reason === 'file_changed' && isConversationDatabase(changedFile)) {
                  // The list names a written conversation by its time; a server is not asked about all the others.
                  databaseChanged({ agentId, sourceKey, refreshSources: true, ...(sharedStore ? { changedNativeSessionIds: [] } : {}) },
                    settings.worker.tickIntervalMs);
                  return;
                }
                changed({ agentId, sourceKey,
                  refreshSources: reason !== 'file_changed' || isNewTranscript(changedFile),
                  ...(changedNativeSessionIds ? { changedNativeSessionIds } : {}) });
              },
            }) : null;
            const demand = sharedStore ? await registering!.catch(error => {
              // An Agent that never ran here has no store yet. Its conversations are listed all the same.
              if (refreshController.signal.aborted) throw error;
              logger.warn('[memoryWorker] New conversations of an Agent are found only when Memory starts: its store cannot be watched', {
                agentId, message: error instanceof Error ? error.message : String(error) });
              return null;
            }) : await registering;
            if (demand) createdDemands.push(demand);
            return { descriptor: { agentId, sourceKey, source: admittedSource.source, occurrenceId: boundary.occurrenceId }, demand };
          } catch (error) {
            if (!refreshController.signal.aborted) refreshController.abort(error);
            throw error;
          }
        }));
      } finally {
        operationSignal.removeEventListener('abort', onOperationAbort);
      }
      operationSignal.throwIfAborted();
      for (const outcome of settled) {
        if (outcome.status === 'rejected') throw outcome.reason;
      }
      for (const outcome of settled) {
        if (outcome.status === 'fulfilled' && outcome.value !== null) next.push(outcome.value);
      }
      operationSignal.throwIfAborted();
      records = next;
      configuredSourceKeys = [...nextConfiguredSourceKeys];
    } catch (error) {
      refreshAllSources ||= fullRefresh;
      const toDispose = new Set<ObservationDemand>(createdDemands);
      for (const record of next) {
        if (!prior.has(record) && record.demand) toDispose.add(record.demand);
      }
      await Promise.all([...toDispose].map(demand => demand.dispose()));
      throw error;
    }
    const active = new Set(next);
    await Promise.all([...prior].filter(record => !active.has(record)).map(record => record.demand?.dispose()));
  };

  const getSnapshot = (): MemoryExternalTranscriptSourcesSnapshot => ({
    sources: records.map(({ descriptor, demand }) => {
      const current = demand?.readObservation();
      const pending = demand ? pendingObservations.get(demand) : undefined;
      const snapshot = current && pending?.lifetime === current.lifetime
        ? { lifetime: current.lifetime, ...(pending.changedFiles && current.changedFiles
          ? { changedFiles: [...new Set([...pending.changedFiles, ...current.changedFiles])] } : {}) }
        : current;
      if (demand && snapshot) pendingObservations.set(demand, snapshot);
      if (!snapshot || snapshot.lifetime.aborted) return descriptor;
      let id = observationIds.get(snapshot.lifetime);
      if (!id) { id = String(++nextObservationId); observationIds.set(snapshot.lifetime, id); }
      return { ...descriptor, observation: { id, ...('changedFiles' in snapshot && snapshot.changedFiles ? { changedFiles: snapshot.changedFiles } : {}) } };
    }),
    configuredSourceKeys,
    changes: [...changes.values()],
  });

  return {
    configure, refresh, release, getSnapshot,
    hasPendingChanges: () => changes.size > 0,
    takeSnapshot() {
      const snapshot = getSnapshot();
      changes.clear();
      for (const { demand } of records) if (demand) pendingObservations.delete(demand);
      return snapshot;
    },
    attach(next: MemoryExternalObservation) {
      observation = next;
      refreshAllSources = true;
      input.onChange(true);
      return () => { if (observation === next) { observation = null; input.onChange(true); } };
    },
    async dispose() {
      stopped = true;
      lifetime.abort();
      stopWatching();
      await release();
      observation = null;
    },
  };
}

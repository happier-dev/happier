import { join } from 'node:path';
import { resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents';
import { areSameAgentRoutingIdentity, indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@happier-dev/agents/runtime/identity/routing';
import axios from '@/api/client/credentialAxios';
import { createCoalescedScheduler } from '@happier-dev/plugin-sdk/async';
import type { AgentExternalSessionSource, AgentExternalSessionsReadAccountingRequest, AgentExternalSessionsReadAccountingResult, AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';
import { UsageSourceDeleteResultV1Schema } from '@happier-dev/protocol/usage/usageSources';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { fetchAccountProfile } from '@/api/accountProfile';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { acquireAuthoritativePluginRuntimeRegistryLease, tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createExternalSessionSourceKeyOwnerFromAgentProjection } from '@/plugins/projection/registry/externalSessionSources';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { readRegistryCatalogHook } from '@/agent/catalog/runtimeEntry';
import { readConfiguredExternalSessionSettings, subscribeConfiguredExternalSessionSettings } from '@/session/external/configuredSourceSettings';
import { configuredExternalSessionSourcesUseConnectedProfiles, type ConfiguredExternalSessionSourceAgentContribution } from '@/session/external/configuredSourceMaterializer';
import { preservesExternalSessionSourceIdentity } from '@/session/external/sourceIdentity';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';
import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import type { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import type { StoredCredentials } from '@/persistence';
import type { createExternalSessionObservationDaemonProjection } from '@/api/session/external/leases/createExternalSessionObservationDaemonProjection';
import { createUsageObservationPublisher } from '../createUsageObservationPublisher';
import { createNativeUsageCaptureStore, type NativeUsageCaptureAuthority, type NativeUsageCaptureSource } from './nativeUsageCaptureState';
import { createNativeUsageCollector, type NativeUsageCollectorDependencies } from './nativeUsageCollector';
import { discoverNativeUsageSourceMetadata, resolveNativeUsageSourceMetadata, type NativeUsageSourceBoundary } from './nativeUsageSourceDiscovery';
import { logger } from '@/ui/logger';
import { ensureExternalSessionIdentity, lookupClaimedExternalSessionIdentities } from '@/api/session/external/linking/externalSessionIdentity';
import type { UnresolvedExternalConversation } from '@/api/session/external/linking/externalSessionIdentityBackfill';
import { resolveExternalSessionIdentityTag } from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import { createNativeUsageProjectResolver } from './nativeUsageProjectResolver';

export type NativeUsageDaemonRuntimeInput = Readonly<{
    authority: NativeUsageCaptureAuthority;
    installationId: string;
    activeServerDir: string;
    serverHttpBaseUrl: string;
    token: string;
    storage: DeviceLocalSecretStorage;
    budgetRegistry: ExecutionBudgetRegistry;
    /** Capture Account Project key material once for this Machine lifetime. */
    readCredentials(): Promise<StoredCredentials | null>;
    /** Conversations whose Session is not matched yet, or null while that isn't known. */
    waitForExternalSessionIdentityBackfill?(): Promise<readonly UnresolvedExternalConversation[] | null>;
    observation: Pick<ReturnType<typeof createExternalSessionObservationDaemonProjection>, 'registerAccountingSource'>;
    invalidateSources?(): void;
}>;

/** Reads only the canonical source already admitted by durable capture custody. */
export async function readNativeUsageAccountingAtAdmission(input: Parameters<typeof resolveNativeUsageSourceMetadata>[0] & Readonly<{
    admittedSourceKey: string;
    cursor?: string;
    changedNativeSessionIds?: readonly string[];
    changedNativeInferences?: AgentExternalSessionsReadAccountingRequest['changedNativeInferences'];
    changedFiles?: readonly string[];
}>): Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAccountingResult>> {
    const admitted = await resolveNativeUsageSourceMetadata({ ...input, includeAccountingSource: false });
    if (!admitted.ok) return admitted;
    return await input.boundary.externalSessions.readAccounting({ source: admitted.value.descriptor.source, cursor: input.cursor,
        ...(input.changedNativeSessionIds === undefined ? {} : { changedNativeSessionIds: input.changedNativeSessionIds }),
        ...(input.changedNativeInferences === undefined ? {} : { changedNativeInferences: input.changedNativeInferences }),
        ...(input.changedFiles === undefined ? {} : { changedFiles: input.changedFiles }), signal: input.signal });
}

/** Captures one authenticated Machine lifetime; finite reads keep their admitted input. */
export function createNativeUsageDaemonRuntime(input: NativeUsageDaemonRuntimeInput) {
    const lifetime = new AbortController();
    let discovered = false;
    let sourceAgents: readonly ConfiguredExternalSessionSourceAgentContribution[] = [];
    // Capture private Account material once for Project reads. Every HTTP call
    // uses this Machine lifetime's bearer; the server owns token revocation.
    const capturedCredentials = input.readCredentials().then(value => value && readAccountIdFromToken(value.token) === input.authority.accountId
        ? { ...value, token: input.token } : null).catch(() => null);
    const resolveBoundary = async (registry: ResolvedExecutablePluginRuntimeRegistry, agentId: string): Promise<NativeUsageSourceBoundary | null> => {
        const catalogEntry = await readRegistryCatalogHook(registry, agentId, entry => entry);
        const runtime = registry.agentRuntimesByAgentId.get(agentId);
        if (!runtime?.externalSessions || !runtime.isCurrent() || runtime.retirementSignal.aborted) return null;
        return { catalogEntry, externalSessions: runtime.externalSessions, occurrenceId: runtime.occurrenceId,
            retirementSignal: runtime.retirementSignal, isCurrent: runtime.isCurrent };
    };
    const acquireBoundary = async (agent: NativeUsageCaptureSource['agent']) => {
        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
        if (!lease) return null;
        try {
            const registryGeneration = pluginReloadController.getState().generation;
            const agents = lease.registry.contributes.agents;
            // Restored consent resumes through this boundary without a discovery request.
            sourceAgents = agents;
            const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(agents), agent);
            if (!agentId) return null;
            const boundary = await resolveBoundary(lease.registry, agentId);
            return boundary ? { agents, agentId, boundary, registryGeneration } : null;
        } finally { await lease.release(); }
    };
    type SubscribedSource = Pick<NonNullable<Awaited<ReturnType<typeof acquireBoundary>>>, 'boundary' | 'registryGeneration'>
        & Readonly<{ source: AgentExternalSessionSource }>;
    const readAccounting = async (
        source: NativeUsageCaptureSource,
        signal: AbortSignal,
        changedNativeSessionIds?: readonly string[],
        changedFiles?: readonly string[],
        changedNativeInferences?: AgentExternalSessionsReadAccountingRequest['changedNativeInferences'],
        subscribed?: SubscribedSource,
    ): ReturnType<NativeUsageCollectorDependencies['readAccounting']> => {
        if (signal.aborted || lifetime.signal.aborted) return { ok: false, code: 'unavailable' };
        const request = { cursor: source.cursor, signal: AbortSignal.any([signal, lifetime.signal]),
            ...(changedNativeSessionIds === undefined ? {} : { changedNativeSessionIds }),
            ...(changedNativeInferences === undefined ? {} : { changedNativeInferences }),
            ...(changedFiles === undefined ? {} : { changedFiles }) };
        const current = subscribed && pluginReloadController.getState();
        if (subscribed && current?.activeRegistry && current.generation === subscribed.registryGeneration
            && subscribed.boundary.isCurrent() && !subscribed.boundary.retirementSignal.aborted) {
            return await subscribed.boundary.externalSessions.readAccounting({ ...request, source: subscribed.source });
        }
        const acquired = await acquireBoundary(source.agent);
        if (!acquired) return { ok: false, code: 'unavailable' };
        return await readNativeUsageAccountingAtAdmission({ ...acquired, ...request, source: source.source,
            admittedSourceKey: source.sourceKey, activeServerDir: input.activeServerDir });
    };
    const metadata = async (source: NativeUsageCaptureSource, signal: AbortSignal, admittedSourceKey?: string) => {
        if (signal.aborted || lifetime.signal.aborted) return null;
        const acquired = await acquireBoundary(source.agent);
        if (!acquired) return null;
        const resolved = await resolveNativeUsageSourceMetadata({ ...acquired, source: source.source,
            activeServerDir: input.activeServerDir, signal, ...(admittedSourceKey ? { admittedSourceKey } : {}) });
        return resolved.ok ? { ...acquired, ...resolved.value } : null;
    };
    // Native history capture uses the HTTP ingest owner.
    const publisher = createUsageObservationPublisher({ token: input.token, apiServerUrl: input.serverHttpBaseUrl,
        emitUsageEvent: () => null });
    const custodyKey = input.storage.deriveOpaqueIdentity({ purpose: 'usage_accounting_identity',
        value: JSON.stringify(['capture', input.authority.serverId, input.authority.accountId, input.authority.machineId]) });
    let unresolvedConversations: readonly UnresolvedExternalConversation[] = [];
    const collector = createNativeUsageCollector({
        authority: input.authority, storage: input.storage, budgetRegistry: input.budgetRegistry,
        workAttribution: { ...input.authority, installationId: input.installationId },
        ...(input.waitForExternalSessionIdentityBackfill ? {
            nativeSessionLinks: {
                waitForBackfill: async () => {
                    const unresolved = await input.waitForExternalSessionIdentityBackfill?.();
                    unresolvedConversations = unresolved ?? [];
                    return Boolean(unresolved);
                },
                resolve: async (source, threads, signal) => {
                    const hasQualifiedSources = [...threads.values()].some(thread => thread.sessionSourceFields);
                    if (hasQualifiedSources && !sourceAgents.length) await acquireBoundary(source.agent);
                    const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(sourceAgents), source.agent)
                        ?? resolveBundledAgentIdFromContributionIdentity(source.agent);
                    if (!agentId) return { claims: new Map(), failed: false };
                    const sourceKeyOwner = hasQualifiedSources
                        ? createExternalSessionSourceKeyOwnerFromAgentProjection({ agents: sourceAgents }, agentId, source.source)
                        : null;
                    const sourceTag = (nativeSessionId: string, sourceKey: string) => resolveExternalSessionIdentityTag({
                        machineId: input.authority.machineId, agentId, remoteSessionId: nativeSessionId,
                    }, sourceKey);
                    // A Session Happier ran is recorded under the source root, a Browse link under the row's own selector (a Claude project).
                    const tags = new Map<string, { root: string; selector: string | null }>();
                    for (const [key, { nativeSessionId, sessionSourceFields }] of threads) {
                        const root = sourceTag(nativeSessionId, source.sourceKey);
                        if (!sessionSourceFields) { tags.set(key, { root, selector: null }); continue; }
                        if (!sourceKeyOwner) continue;
                        const sessionSource = { ...source.source, ...sessionSourceFields };
                        const selectorKey = preservesExternalSessionSourceIdentity(source.source, sessionSource)
                            ? sourceKeyOwner.resolveSourceKey(sessionSource) : null;
                        tags.set(key, { root, selector: selectorKey === null ? null : sourceTag(nativeSessionId, selectorKey) });
                    }
                    const { claims: indexed, failed } = await lookupClaimedExternalSessionIdentities({ token: input.token,
                        tags: [...tags.values()].flatMap(({ root, selector }) => selector === null ? [root] : [root, selector]), signal });
                    const claims = new Map<string, { sessionId: string; externalIdentityTag: string } | null>();
                    for (const [key, { root, selector }] of tags) {
                        let claim = indexed.get(root);
                        if (claim === undefined) continue;
                        if (claim === null) {
                            const { nativeSessionId } = threads.get(key)!;
                            const session = unresolvedConversations.find(conversation => conversation.remoteSessionId === nativeSessionId
                                && areSameAgentRoutingIdentity(conversation.agentId, agentId));
                            if (session) {
                                // The Session's own identity goes with these rows, also when another source of this
                                // conversation recorded it first. Without it they would count beside its earlier totals.
                                const credentials = await capturedCredentials;
                                if (!credentials) continue;
                                const externalIdentityTag = await ensureExternalSessionIdentity({ credentials, sessionId: session.sessionId,
                                    externalIdentityTag: root, signal }).catch(() => undefined);
                                if (externalIdentityTag === undefined) continue;
                                if (externalIdentityTag !== null) claim = { sessionId: session.sessionId, externalIdentityTag };
                            }
                        }
                        if (claim === null && selector !== null) claim = indexed.get(selector);
                        if (claim !== undefined) claims.set(key, claim);
                    }
                    return { claims, failed };
                },
            },
        } : {}),
        onSourceChanged: () => {
            if (!lifetime.signal.aborted) input.invalidateSources?.();
        },
        beginProjectResolution: createNativeUsageProjectResolver({ authority: input.authority, storage: input.storage,
            serverHttpBaseUrl: input.serverHttpBaseUrl, readCredentials: async () => await capturedCredentials }),
        store: createNativeUsageCaptureStore({ authority: input.authority, storage: input.storage,
            path: join(input.activeServerDir, 'usage', `${custodyKey}.sealed`) }),
        discoverSources: async signal => {
            signal.throwIfAborted();
            discovered = true;
            const lease = await acquireAuthoritativePluginRuntimeRegistryLease({ signal });
            try {
                const { registry } = lease;
                const agents = registry.contributes.agents;
                sourceAgents = agents;
                // Keep the registry lease until its settings read settles, including a failed profile read.
                const [settings, account] = await Promise.allSettled([
                    readConfiguredExternalSessionSettings({ agents, registry, signal }),
                    configuredExternalSessionSourcesUseConnectedProfiles(agents)
                        ? fetchAccountProfile({ token: input.token, signal })
                        : { connectedServicesV2: [] },
                ]);
                if (settings.status === 'rejected') throw settings.reason;
                const configuredSettings = settings.value;
                pluginSettings.observe(configuredSettings);
                if (account.status === 'rejected') throw account.reason;
                const descriptors = await discoverNativeUsageSourceMetadata({ agents, account: account.value,
                    configuredSettings,
                    activeServerId: input.authority.serverId, activeServerDir: input.activeServerDir,
                    signal, resolveBoundary: agentId => resolveBoundary(registry, agentId),
                });
                // Only the registry knows that an absent Agent is a plugin that refused to start.
                const refused = new Set((registry.targetActivationFacts ?? []).filter(fact => fact.status === 'unavailable'
                    && fact.diagnostics.some(diagnostic => diagnostic.code === 'plugin_activation_failed')).map(fact => fact.pluginId));
                return descriptors.map(descriptor => descriptor.error === 'agent_unavailable' && refused.has(descriptor.agent.pluginId)
                    ? { ...descriptor, error: 'plugin_activation_failed' } : descriptor);
            } finally {
                await lease.release().catch(report);
            }
        },
        resolveRoot: async (source, root) => {
            const current = await metadata(source, lifetime.signal);
            if (!current) throw new Error('usage_source_unavailable');
            const field = current.metadata.accountingSource?.rootField;
            if (!field) throw new Error('usage_source_root_override_unsupported');
            const updated: Record<string, AgentExternalSessionSource[string]> = { ...source.source };
            if (root === null) delete updated[field];
            else updated[field] = expandHomeDirPath(root);
            const resolved = await resolveNativeUsageSourceMetadata({ ...current, source: { ...updated, kind: source.source.kind },
                activeServerDir: input.activeServerDir, signal: lifetime.signal });
            if (!resolved.ok) throw new Error('usage_source_root_invalid');
            return { ...resolved.value.descriptor, rootKind: root === null ? 'default' as const : 'override' as const };
        },
        readAccounting,
        subscribeSource: async (source, onChange, signal) => {
            let demand: Awaited<ReturnType<NativeUsageDaemonRuntimeInput['observation']['registerAccountingSource']>> | null = null;
            let subscribed: SubscribedSource | undefined;
            let disposed = false;
            let refreshDemand: Promise<void> | null = null;
            let refreshRequested = false;
            const bind = async () => {
                const resolved = await metadata(source, signal, source.sourceKey);
                const observation = resolved?.metadata.accountingSource;
                if (!resolved || !observation) throw new Error('usage_source_observation_unavailable');
                if (disposed || signal.aborted || lifetime.signal.aborted) return;
                if (!resolved.boundary.isCurrent() || resolved.boundary.retirementSignal.aborted) throw new Error('usage_source_observation_unavailable');
                const next = await input.observation.registerAccountingSource({
                    resource: { pluginId: source.agent.pluginId, agentLocalId: source.agent.localId,
                        occurrenceId: resolved.boundary.occurrenceId, resourceKey: observation.resourceKey,
                        retirementSignal: AbortSignal.any([signal, lifetime.signal, resolved.boundary.retirementSignal]) },
                    source: resolved.descriptor.source, changeObservation: observation.changeObservation,
                    ...(observation.changeObservation === 'watch_file_changes' && observation.watchFileChanges
                        ? { watchFileChanges: observation.watchFileChanges } : {}),
                    onChange: ({ reason, changedNativeSessionIds, changedNativeInferences }) => {
                        if (disposed || signal.aborted || lifetime.signal.aborted) return;
                        onChange(changedNativeSessionIds, changedNativeInferences);
                        if (reason !== 'topology_changed') return;
                        refresh();
                    },
                });
                if (disposed || signal.aborted || lifetime.signal.aborted) { await next.dispose(); return; }
                const previous = demand;
                demand = next;
                const { boundary, registryGeneration } = resolved;
                subscribed = { boundary, registryGeneration, source: resolved.descriptor.source };
                await previous?.dispose();
                return resolved.boundary.retirementSignal;
            };
            const refresh = () => {
                refreshRequested = true;
                if (refreshDemand) return;
                // Topology changes refresh this observation; the collector owns plugin retirement.
                refreshDemand = (async () => {
                    while (refreshRequested && !disposed && !signal.aborted && !lifetime.signal.aborted) {
                        refreshRequested = false;
                        await bind();
                    }
                })().finally(() => {
                    refreshDemand = null;
                });
                void refreshDemand.catch(error => logger.warn('[USAGE] Accounting observation refresh failed', {
                    code: error instanceof Error ? error.name : 'usage_source_failed',
                }));
            };
            const retirementSignal = await bind();
            return {
                retirementSignal,
                readAccounting: (source, signal, changedNativeSessionIds, changedFiles, changedNativeInferences) =>
                    readAccounting(source, signal, changedNativeSessionIds, changedFiles, changedNativeInferences, subscribed),
                readObservation: () => demand?.readObservation() ?? {},
                async dispose() { disposed = true; await refreshDemand?.catch(() => {}); await demand?.dispose(); },
            };
        },
        publishNativeBatch: async (observations, signal, checkpointFallback, startIndex, sourceCoverage) => await publisher.publishNativeBatch(observations,
            signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal, checkpointFallback, startIndex, sourceCoverage),
        deleteHistory: async (source, dateRange) => {
            lifetime.signal.throwIfAborted();
            const response = await axios.post(`${input.serverHttpBaseUrl}/v2/usage-events/delete-native-history`, {
                machineId: input.authority.machineId, sourceRootKey: source.sourceId,
                ...(dateRange ? { dateRange } : {}),
            }, { headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${input.token}` },
                signal: lifetime.signal });
            return UsageSourceDeleteResultV1Schema.parse(response.data);
        },
    });
    const report = (error: unknown) => logger.warn('[USAGE] Native accounting source update failed', {
        code: error instanceof Error ? error.name : 'usage_source_failed',
    });
    const refresh = createCoalescedScheduler({
        async drain() {
            try {
                await initialized;
                if (lifetime.signal.aborted) return;
                const sources = await collector.get();
                if (discovered || sources.some(source => source.consent === 'enabled')) await collector.discover();
            } catch (error) {
                report(error);
            }
        },
    });
    const unsubscribeRegistry = pluginReloadController.subscribe(refresh.trigger);
    const pluginSettings = subscribeConfiguredExternalSessionSettings({
        readAgents: () => sourceAgents,
        async readSettings(signal) {
            const lease = await acquireAuthoritativePluginRuntimeRegistryLease({ signal });
            try {
                return await readConfiguredExternalSessionSettings({ agents: lease.registry.contributes.agents, registry: lease.registry, signal });
            } finally {
                await lease.release().catch(report);
            }
        },
        onChange: refresh.trigger,
    });
    const initialized = collector.initialize();
    void initialized.catch(report);
    return {
        owner: { serverId: input.authority.serverId, machineId: input.authority.machineId,
            installationId: input.installationId, custodianAccountId: input.authority.accountId,
            service: {
                discover: collector.discover,
                get: collector.get,
                setConsent: collector.setConsent,
                stop: collector.stop,
                setRoot: collector.setRoot,
                deleteHistory: collector.deleteHistory,
            } },
        flushPending: collector.flushPending,
        requestPendingPublication(options?: Parameters<typeof collector.retryPendingPublication>[0]) {
            void collector.retryPendingPublication(options).catch(report);
        },
        async dispose() { lifetime.abort(); refresh.dispose(); unsubscribeRegistry(); pluginSettings.dispose(); await collector.dispose(); },
    };
}

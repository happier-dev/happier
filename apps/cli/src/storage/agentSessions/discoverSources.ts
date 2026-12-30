import { resolveCanonicalAbsolutePath } from '@happier-dev/cli-common/path';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { ExternalSessionAgentIdSchema, ExternalSessionsSourceSchema } from '@happier-dev/protocol/sessions/external/sourceCatalog';

import { activateAgentRuntimeContributionOnDemand } from '@/agent/runtime/registry/activationDemand';
import { fetchAccountProfile } from '@/api/accountProfile';
import { validateExternalMachineSource } from '@/api/session/external/security/validateExternalMachineSource';
import type { StoredCredentials } from '@/persistence';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import {
    configuredExternalSessionSourcesUseConnectedProfiles,
    materializeConfiguredExternalSessionSourceCandidates,
} from '@/session/external/configuredSourceMaterializer';
import { readConfiguredExternalSessionSettings } from '@/session/external/configuredSourceSettings';
import { ExternalSessionProviderFailureError, type IndexedExternalSessionCandidate } from '@/session/external/providerOps';
import { localHistorySourceKey, type LocalHistorySource } from './inventory';

function mergeCandidateFacts(
    previous: IndexedExternalSessionCandidate,
    next: IndexedExternalSessionCandidate,
): IndexedExternalSessionCandidate {
    const entries = [...(previous.logFacts?.segments ?? []), ...(next.logFacts?.segments ?? [])];
    if (entries.length === 0) return previous.updatedAtMs >= next.updatedAtMs ? previous : next;
    const segments = [...new Map(entries.map(segment => [
        resolveCanonicalAbsolutePath(segment.path)?.comparisonKey ?? segment.path, segment,
    ])).values()];
    const newest = previous.updatedAtMs >= next.updatedAtMs ? previous : next;
    return {
        ...newest,
        logFacts: {
            ...newest.logFacts,
            sizeBytes: segments.reduce((sum, segment) => sum + segment.sizeBytes, 0),
            segments,
        },
    };
}

export async function discoverLocalHistorySources(
    input: Readonly<{
        machineId: string;
        serverId?: string;
        readCredentials(): Promise<StoredCredentials | null>;
        agentIds?: readonly string[];
        signal?: AbortSignal;
    }>,
): Promise<readonly LocalHistorySource[]> {
    const { signal } = input;
    signal?.throwIfAborted();
    const lease = await acquireAuthoritativePluginRuntimeRegistryLease({ signal });
    try {
        const selected = input.agentIds ? new Set(input.agentIds.map(normalizeBundledAgentRoutingId)) : null;
        const candidates = lease.registry.contributes.agents.filter(agent =>
            (!selected || selected.has(normalizeBundledAgentRoutingId(agent.id))) && agent.richDefinition?.definition.surfaces?.externalSession.sources.length);
        const capabilities = await Promise.all(candidates.map(async agent => {
            await activateAgentRuntimeContributionOnDemand(lease.registry, agent.id);
            return lease.registry.agentRuntimesByAgentId.get(agent.id)?.externalSessions?.localHistory ? agent : null;
        }));
        const agents = capabilities.flatMap(agent => agent ? [agent] : []);
        if (agents.length === 0) return [];
        const agentsById = new Map(agents.map(agent => [agent.id, agent] as const));
        const configuredSettings = await readConfiguredExternalSessionSettings({ agents, registry: lease.registry, signal });
        const credentials = await input.readCredentials();
        const account = credentials && configuredExternalSessionSourcesUseConnectedProfiles(agents)
            ? await fetchAccountProfile({ token: credentials.token, signal }).catch(() => {
                signal?.throwIfAborted();
                // Locally configured default sources remain usable if the Home is offline.
                return { connectedServicesV2: [] };
            })
            : { connectedServicesV2: [] };
        const configured = materializeConfiguredExternalSessionSourceCandidates({
            agents, account, configuredSettings, activeServerId: input.serverId,
        });
        const validated = await Promise.all(configured.map(async candidate => {
            signal?.throwIfAborted();
            if (candidate.refusal) return null;
            const agent = agentsById.get(candidate.agentId);
            const agentId = ExternalSessionAgentIdSchema.safeParse(candidate.agentId);
            const configuredSource = ExternalSessionsSourceSchema.safeParse(candidate.source);
            if (!agent || !agentId.success || !configuredSource.success) return null;
            const history = lease.registry.agentRuntimesByAgentId.get(agent.id)?.externalSessions?.localHistory;
            const storage = history?.storageForSource(configuredSource.data);
            if (storage !== 'files' && storage !== 'database') return null;
            try {
                const admission = await validateExternalMachineSource({
                    agentId: agentId.data,
                    source: configuredSource.data,
                    env: process.env,
                    localHistory: true,
                });
                if (!admission.ok) return null;
                return { agent, agentId: agentId.data, admission, storage };
            } catch (error) {
                if (error instanceof ExternalSessionProviderFailureError) return null;
                throw error;
            }
        }));
        signal?.throwIfAborted();
        const admitted = new Map<string, LocalHistorySource>();
        for (const entry of validated) {
            if (!entry) continue;
            const { agent, agentId, admission, storage } = entry;
            const { source, sourceKeyOwner, providerOps } = admission;
            const history = providerOps.localHistory;
            const listCandidates = providerOps.listCandidates;
            if (!history || !listCandidates) continue;
            const key = { agentId, sourceKey: sourceKeyOwner.sourceKey };
            const title = agent.richDefinition?.definition.title;
            const label = (typeof title === 'string' ? title : title?.fallback) || agent.id;
            admitted.set(localHistorySourceKey(key), {
                key, label, storage,
                externalSource: source,
                ...(credentials && { annotation: { credentials, machineId: input.machineId, agentId, source, sourceKeyOwner } }),
                ...(history.resolveRoots && {
                    async resolveRoots(signal) { return (await history.resolveRoots!({ source, signal })).roots; },
                }),
                ...(history.findCandidates && {
                    async findCandidates(paths, signal) { return (await history.findCandidates!({ source, paths, signal })).candidates; },
                }),
                async listMetadata(signal) {
                    const rows = new Map<string, IndexedExternalSessionCandidate>();
                    let cursor: string | null = null;
                    const received = new Set<string>();
                    do {
                        signal?.throwIfAborted();
                        const page = await listCandidates({
                            source, signal, includeTitles: false, logFacts: true,
                            // This stays in the daemon. The view's rendered page
                            // applies the ordinary External Sessions reply budget.
                            limit: Number.MAX_SAFE_INTEGER, maxBytes: Number.MAX_SAFE_INTEGER,
                            ...(cursor === null ? {} : { cursor }),
                        });
                        if (page.searchIncomplete) {
                            throw new ExternalSessionProviderFailureError({
                                code: 'agent_error', operation: 'listCandidates', message: 'Local History enumeration was incomplete',
                            });
                        }
                        for (const next of page.candidates) {
                            const previous = rows.get(next.remoteSessionId);
                            rows.set(next.remoteSessionId, previous ? mergeCandidateFacts(previous, next) : next);
                        }
                        cursor = page.nextCursor;
                        if (cursor !== null) {
                            if (received.has(cursor)) {
                                throw new ExternalSessionProviderFailureError({
                                    code: 'agent_error', operation: 'listCandidates', message: 'Local History continuation did not advance',
                                });
                            }
                            received.add(cursor);
                        }
                    } while (cursor !== null);
                    return [...rows.values()];
                },
                async describe(candidates, signal, includeCompanions) {
                    return (await history.describeLogs({ source, candidates, signal, includeCompanions })).logs;
                },
                ...(providerOps.hydrateCandidates && {
                    async hydrate(candidates, signal) {
                        // Keep only the private lookup hints for displayed rows.
                        return await providerOps.hydrateCandidates!({
                            source, candidates: candidates.map(({ logFacts, ...candidate }) => ({
                                ...candidate,
                                ...(logFacts && { logFacts: {
                                    sizeBytes: null, ...(logFacts.primaryPath && { primaryPath: logFacts.primaryPath }),
                                    ...(logFacts.relatedPaths && { relatedPaths: logFacts.relatedPaths }),
                                } }),
                            })), signal,
                            localHistory: true, maxBytes: Number.MAX_SAFE_INTEGER,
                        });
                    },
                }),
                ...(history.retention && {
                    retention: {
                        read: signal => history.retention!.read({ source, signal }),
                        write: ({ days, expectedCurrentDays }, signal) => history.retention!.write({ source, days, expectedCurrentDays, signal }),
                    },
                }),
                ...(history.keep && { keep: (locator, signal) => history.keep!({ source, ...locator, signal }) }),
            });
        }
        return [...admitted.values()];
    } finally {
        await lease.release();
    }
}

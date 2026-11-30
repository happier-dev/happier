import { resolveCanonicalAbsolutePath } from '@happier-dev/cli-common/path';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents';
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
import { ExternalSessionProviderFailureError, type IndexedExternalSessionCandidate } from '@/session/external/providerOps';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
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
    const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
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
        const settings = getActiveAccountSettingsSnapshot();
        const credentials = await input.readCredentials();
        const account = credentials && configuredExternalSessionSourcesUseConnectedProfiles(agents)
            ? await fetchAccountProfile({ token: credentials.token, signal }).catch(() => {
                signal?.throwIfAborted();
                // Locally configured default sources remain usable if the Home
                // is offline. Destructive annotation still fails closed below.
                return { connectedServicesV2: [] };
            })
            : { connectedServicesV2: [] };
        const configured = materializeConfiguredExternalSessionSourceCandidates({
            agents, account, agentSettings: settings?.settings, activeServerId: input.serverId,
        });
        const admitted = new Map<string, LocalHistorySource>();
        for (const candidate of configured) {
            signal?.throwIfAborted();
            if (candidate.refusal) continue;
            const agent = agents.find(agent => agent.id === candidate.agentId);
            const agentId = ExternalSessionAgentIdSchema.safeParse(candidate.agentId);
            const configuredSource = ExternalSessionsSourceSchema.safeParse(candidate.source);
            if (!agent || !agentId.success || !configuredSource.success) continue;
            let admission;
            try {
                admission = await validateExternalMachineSource({
                    agentId: agentId.data,
                    source: configuredSource.data,
                    env: process.env,
                });
            } catch (error) {
                if (error instanceof ExternalSessionProviderFailureError) continue;
                throw error;
            }
            if (!admission.ok) continue;
            const { source, sourceKeyOwner, providerOps } = admission;
            const history = providerOps.localHistory;
            const listCandidates = providerOps.listCandidates;
            if (!history || !listCandidates) continue;
            const key = { agentId: agentId.data, sourceKey: sourceKeyOwner.sourceKey };
            const title = agent.richDefinition?.definition.title;
            const label = (typeof title === 'string' ? title : title?.fallback) || agent.id;
            admitted.set(localHistorySourceKey(key), {
                key, label, storage: history.storage,
                ...((history.storage === 'files' || history.remove) && { externalSource: source }),
                ...(credentials && { annotation: { credentials, machineId: input.machineId, agentId: agentId.data, source, sourceKeyOwner } }),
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
                        // Log fragments are private inventory data and do not
                        // participate in title hydration or its serialized budget.
                        return await providerOps.hydrateCandidates!({
                            source, candidates: candidates.map(({ logFacts: _logFacts, ...candidate }) => candidate), signal,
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

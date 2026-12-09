import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

const resolveAgentUiBehaviorSpy = vi.hoisted(() => vi.fn((agentId: string) => ({
    externalSessions: {
        browse: {
            order: Number(agentId.replace('agent-', '')) || 0,
        },
    },
})));

vi.mock('@/agents/registry/registryUiBehavior', () => ({
    resolveAgentUiBehavior: resolveAgentUiBehaviorSpy,
}));

vi.mock('@/agents/backendCatalog/currentAgentCapabilities', () => ({
    resolveProjectedExternalSessionsAgent: ({ providerId, projection }: Readonly<{
        providerId: string;
        projection: PluginProjectionV2 | null | undefined;
    }>) => {
        const agent = projection?.agentsById[providerId];
        if (!agent?.externalSessions) return null;
        return { agent, externalSessions: agent.externalSessions };
    },
    supportsProjectedExternalSessionTranscript: () => true,
}));

import { listExternalSessionBrowseProviderIds } from './resolveExternalSessionBrowseSourceOptions';

function createProvidersProjection(count: number): PluginProjectionV2 {
    const agentsById: Record<string, any> = {};
    for (let i = 0; i < count; i += 1) {
        // Reverse order to force O(N log N) comparator invocations during sort.
        const id = `agent-${count - i}`;
        agentsById[id] = {
            id,
            title: `Agent ${count - i}`,
            externalSessions: {
                agent: { pluginId: `plugin.${id}`, localId: id },
                operations: { listCandidates: true, resolveLinkIdentity: true },
                sources: [{ sourceKind: 'local', resumeOnly: false }],
            },
        };
    }
    return {
        v: 2,
        agentsById,
    } as unknown as PluginProjectionV2;
}

describe('W26-T External Sessions UI loop cost contracts', () => {
    it('listExternalSessionBrowseProviderIds resolves UI behavior at most once per provider (O(N), not O(N log N))', () => {
        resolveAgentUiBehaviorSpy.mockClear();
        const providerCount = 24;
        const projection = createProvidersProjection(providerCount);

        const sorted = listExternalSessionBrowseProviderIds({
            projection,
            machineId: 'machine-1',
            interaction: 'openSession',
        });

        expect(sorted).toHaveLength(providerCount);
        expect(sorted[0]).toBe('agent-1');
        expect(sorted[providerCount - 1]).toBe(`agent-${providerCount}`);
        // Cost contract: precompute sort keys once per provider (24 calls),
        // never inside Array.prototype.sort comparator (~150+ calls).
        expect(resolveAgentUiBehaviorSpy.mock.calls.length).toBeLessThanOrEqual(providerCount);
    });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { workflowTriggerHealthSourceRevisionV1, type WorkflowTriggerHealthSourceV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { DeploymentEnvironmentHeaderV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentSavedCheckSnapshot } from './observeDeploymentSavedChecks';

const {
    listWorkflowTriggerPageMock,
    readHealthResultProjectionsForSourcesMock,
    edgeBindingListeners,
    edgeBindingSnapshot,
} = vi.hoisted(() => ({
    listWorkflowTriggerPageMock: vi.fn(),
    readHealthResultProjectionsForSourcesMock: vi.fn(),
    edgeBindingListeners: new Set<() => void>(),
    edgeBindingSnapshot: {
        current: undefined as {
            freshness: string;
            pending: string;
            value?: unknown;
            error?: { code?: string; retryable?: boolean };
        } | undefined,
    },
}));

vi.mock('@/sync/domains/workflows/workflowTriggerActions', () => ({
    listWorkflowTriggerPage: listWorkflowTriggerPageMock,
}));

vi.mock('@happier-dev/plugins-machine-services/health-results', () => ({
    healthResultCheckpointKey: (id: string) => `checkpoint:${id}`,
    readHealthResultProjectionsForSources: readHealthResultProjectionsForSourcesMock,
}));

vi.mock('@/sync/api/plugins/data/activePluginAccountKvClient', () => ({
    createActivePluginAccountKvClient: () => ({}),
}));

vi.mock('@/sync/api/plugins/data/pluginCollectionChangeWatch', () => ({
    registerActivePluginCollectionChangeWatch: () => ({ dispose() {} }),
}));

vi.mock('@/sync/domains/plugins/availability/projection', () => ({
    readPluginAccountAvailability: () => ({ subscribe: () => () => {} }),
}));

vi.mock('@/components/machines/resources/useMachineServiceResource', () => ({
    createMachineServiceResourceBinding: () => ({
        selection: {
            getSnapshot: () => edgeBindingSnapshot.current,
            subscribe: (listener: () => void) => {
                edgeBindingListeners.add(listener);
                return () => { edgeBindingListeners.delete(listener); };
            },
        },
    }),
}));

const { observeDeploymentSavedChecks } = await import('./observeDeploymentSavedChecks');
const { domainHealthObserver } = await import('./observeEnvironmentHealth');

afterEach(() => {
    listWorkflowTriggerPageMock.mockReset();
    readHealthResultProjectionsForSourcesMock.mockReset();
    edgeBindingListeners.clear();
    edgeBindingSnapshot.current = undefined;
});

function buildFixture(environmentId: string, idx: number) {
    const automationId = `auto-${environmentId}`;
    const triggerId = `33333333-3333-4333-8333-${String(idx).padStart(12, '0')}` as WorkflowTriggerHealthSourceV1['triggerId'];
    const sourceInstanceId = createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId });
    const checkId = `check-${environmentId}`;
    const source: WorkflowTriggerHealthSourceV1 = {
        sourceInstanceId,
        revision: workflowTriggerHealthSourceRevisionV1(automationId, triggerId, 1),
        enabled: true,
        observer: null,
        automationId,
        triggerId,
        templateVersion: 1,
        source: {
            v: 1,
            subject: { kind: 'environment', environmentId },
            checks: [{
                checkId,
                kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
                binding: { kind: 'healthCheck' },
                config: { endpoint: `https://${environmentId}.test/health`, expectStatus: 200 },
                periodMs: 300_000,
                consecutiveFailuresBeforeAlerting: 1,
            }],
        },
    };
    const projection = {
        source: { sourceInstanceId, subject: { kind: 'environment' as const, environmentId } },
        projection: {
            members: [{ automationId, triggerId, triggerRevision: 1 }],
            checks: [{ checkId, result: { status: 'up' as const, observedAt: 1 } }],
        },
    };
    return { environmentId, automationId, triggerId, sourceInstanceId, checkId, source, projection };
}

describe('W30-B UI deployments Pass 3 cost contracts', () => {
    it('coalesces N same-tick { definitions: true } saved-check subscriptions into 1 batched listWorkflowTriggerPage RPC', async () => {
        const envs = Array.from({ length: 12 }, (_, idx) => `env-def-${idx + 1}`);
        const fixtures = envs.map((envId, idx) => buildFixture(envId, idx + 1));
        const lifetime = { scope: { serverId: 'srv-w30b', accountId: 'acct-1' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };

        readHealthResultProjectionsForSourcesMock.mockImplementation(async () => new Map());
        listWorkflowTriggerPageMock.mockImplementation(async (request: { healthSource?: { environmentId?: string; sourceInstanceIds?: readonly string[] } }) => {
            const hs = request.healthSource;
            if (hs?.sourceInstanceIds) {
                return { healthSources: fixtures.filter(f => hs.sourceInstanceIds!.includes(f.sourceInstanceId)).map(f => f.source) };
            }
            if (hs?.environmentId) {
                return { healthSources: fixtures.filter(f => f.environmentId === hs.environmentId).map(f => f.source) };
            }
            return { healthSources: [] };
        });

        const snapshots = new Map<string, DeploymentSavedCheckSnapshot>();
        const subs = envs.map(envId => observeDeploymentSavedChecks(lifetime, envId, snap => snapshots.set(envId, snap), { definitions: true }));
        try {
            await vi.waitFor(() => {
                for (const envId of envs) {
                    expect(snapshots.get(envId)?.definitions.status).toBe('ready');
                    expect(snapshots.get(envId)?.definitions.sources).toHaveLength(1);
                    expect(snapshots.get(envId)?.definitions.sources[0]?.automationId).toBe(`auto-${envId}`);
                }
            });

            // 12 same-tick subscriptions with { definitions: true } must coalesce into 1 batched RPC, not 12 serial/fanned-out RPCs.
            expect(listWorkflowTriggerPageMock).toHaveBeenCalledTimes(1);
            expect(listWorkflowTriggerPageMock).toHaveBeenNthCalledWith(
                1,
                { healthSource: { sourceInstanceIds: fixtures.map(f => f.sourceInstanceId) } },
                expect.objectContaining({ accountLifetime: lifetime }),
            );
        } finally {
            for (const sub of subs) sub.dispose();
        }
    });

    it('matches N domain health rows in O(N) instead of O(N^2) scans during domainHealthObserver updates', () => {
        const count = 200;
        const lifetime = { scope: { serverId: 'srv-edge', accountId: 'acct-1' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const environment = {
            id: 'env-edge-1',
            controllerMachineId: 'machine-ctrl-1',
            runtimeTargetLinkId: 'link-1',
        } as unknown as DeploymentEnvironmentHeaderV1;
        const runtimeTargetLink = {
            id: 'link-1',
            targetKind: 'ownServer',
        } as unknown as DeploymentTargetLinkHeaderV1;

        let domainIdPropertyReads = 0;
        const domainHealthRows = Array.from({ length: count }, (_, idx) => {
            const domainId = `dom-${idx}`;
            return {
                get domainId() {
                    domainIdPropertyReads += 1;
                    return domainId;
                },
                domainRevision: 1,
                facts: { status: 'healthy', observedAtMs: 100 },
            };
        });

        edgeBindingSnapshot.current = {
            freshness: 'fresh',
            pending: 'idle',
            value: {
                ok: true,
                environmentId: 'env-edge-1',
                targetLinkId: 'link-1',
                domainHealth: domainHealthRows,
                domainHealthRefusals: [],
            },
        };

        const initialItems = Array.from({ length: count }, (_, idx) => ({
            domain: { id: `dom-${idx}`, targetLinkId: 'link-1', revision: 1 },
        })) as never[];

        const published: unknown[][] = [];
        const observer = domainHealthObserver(lifetime, async () => {
            throw new Error('should not read metadata when environmentDetail is supplied');
        });
        const abort = new AbortController();
        const stop = observer(
            { serverId: 'srv-edge', accountId: 'acct-1' } as never,
            'env-edge-1',
            initialItems,
            next => { published.push(next as unknown[]); },
            { signal: abort.signal, environmentDetail: { environment, runtimeTargetLink } } as never,
        );
        try {
            expect(published.length).toBe(1);
            expect((published[0]![count - 1] as { health?: { status?: string } }).health?.status).toBe('healthy');
            // O(N) map indexing reads each domainHealth row's domainId once (200 reads), whereas O(N^2) .find() reads ~20,100 times!
            expect(domainIdPropertyReads).toBeLessThanOrEqual(count * 2);
        } finally {
            stop();
        }
    });
});

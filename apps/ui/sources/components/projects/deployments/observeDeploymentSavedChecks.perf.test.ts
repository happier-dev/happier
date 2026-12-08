import { afterEach, expect, it, vi } from 'vitest';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { workflowTriggerHealthSourceRevisionV1, type WorkflowTriggerHealthSourceV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { DeploymentSavedCheckSnapshot } from './observeDeploymentSavedChecks';

const { listWorkflowTriggerPageMock, readHealthResultProjectionsForSourcesMock } = vi.hoisted(() => ({
    listWorkflowTriggerPageMock: vi.fn(),
    readHealthResultProjectionsForSourcesMock: vi.fn(),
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

const { observeDeploymentSavedChecks } = await import('./observeDeploymentSavedChecks');

afterEach(() => {
    listWorkflowTriggerPageMock.mockReset();
    readHealthResultProjectionsForSourcesMock.mockReset();
});

function buildFixture(environmentId: string, idx: number) {
    const automationId = `auto-${environmentId}`;
    const triggerId = `33333333-3333-4333-8333-33333333330${idx}` as WorkflowTriggerHealthSourceV1['triggerId'];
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

it('batches multi-environment saved-check definition reads into 1 sourceInstanceIds RPC in refresh and stopDefinitionChanges (W3-1)', async () => {
    const envs = ['env-a', 'env-b', 'env-c'] as const;
    const fixtures = envs.map((envId, idx) => buildFixture(envId, idx + 1));
    const lifetime = { scope: { serverId: 'srv-batch', accountId: 'acct-1' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };

    readHealthResultProjectionsForSourcesMock.mockImplementation(async (_kv: unknown, sourceIds: readonly string[]) => {
        const map = new Map();
        for (const f of fixtures) {
            if (sourceIds.includes(f.sourceInstanceId)) map.set(f.sourceInstanceId, f.projection);
        }
        return map;
    });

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
    const subs = envs.map(envId => observeDeploymentSavedChecks(lifetime, envId, snap => snapshots.set(envId, snap)));
    try {
        await vi.waitFor(() => {
            for (const envId of envs) {
                expect(snapshots.get(envId)?.pending).toBe(false);
                expect(snapshots.get(envId)?.observations).toHaveLength(1);
                expect(snapshots.get(envId)?.observations[0]?.environmentId).toBe(envId);
                expect(snapshots.get(envId)?.definitions.sources).toHaveLength(1);
                expect(snapshots.get(envId)?.definitions.sources[0]?.automationId).toBe(`auto-${envId}`);
            }
        });

        // N=3 environments must fan in to 1 batched listWorkflowTriggerPage call using sourceInstanceIds.
        expect(listWorkflowTriggerPageMock).toHaveBeenCalledTimes(1);
        expect(listWorkflowTriggerPageMock).toHaveBeenNthCalledWith(
            1,
            { healthSource: { sourceInstanceIds: fixtures.map(f => f.sourceInstanceId) } },
            expect.objectContaining({ accountLifetime: lifetime }),
        );

        for (const [label, environmentIds, expected] of [
            ['unrelated Automation', ['another-environment'], 0],
            ['exact Automation', ['env-b'], 1],
            ['gap', undefined, 1],
        ] as const) {
            listWorkflowTriggerPageMock.mockClear();
            publishHomeAccountChange('srv-batch', environmentIds ? ['changed-automation'] : undefined, {
                workflowTriggersAffect: true,
                deploymentSavedCheckEnvironmentIds: environmentIds,
            });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect.soft(listWorkflowTriggerPageMock, label).toHaveBeenCalledTimes(expected);
            if (label === 'exact Automation') {
                expect.soft(listWorkflowTriggerPageMock).toHaveBeenCalledWith(
                    { healthSource: { environmentId: 'env-b' } }, expect.objectContaining({ accountLifetime: lifetime }));
            }
            if (label === 'gap') {
                expect(listWorkflowTriggerPageMock).toHaveBeenCalledWith(
                    { healthSource: { sourceInstanceIds: fixtures.map(f => f.sourceInstanceId) } },
                    expect.objectContaining({ accountLifetime: lifetime }));
            }
        }
    } finally {
        for (const s of subs) s.dispose();
    }
});

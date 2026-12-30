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

function buildFixture(environmentId: string, idx: number, withHistory: boolean) {
    const automationId = `auto-${environmentId}`;
    const triggerId = `33333333-3333-4333-8333-33333333330${idx}` as WorkflowTriggerHealthSourceV1['triggerId'];
    const sourceInstanceId = createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId });
    const checkId = `check-${environmentId}`;
    const history = withHistory ? { lastObservedAt: 1, uptimePercent: 0, days: [
        { dayStartAt: 0, up: 0, down: 1, degraded: 0, unknown: 0, uptimePercent: 0 },
    ] } : null;
    const healthy = { checkId: `healthy-${environmentId}`, name: `Healthy for ${environmentId}` };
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
                name: `Primary for ${environmentId}`,
                kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
                binding: { kind: 'healthCheck' },
                config: { endpoint: `https://${environmentId}.test/health`, expectStatus: 200 },
                periodMs: 300_000,
                consecutiveFailuresBeforeAlerting: 1,
            }],
        },
    };
    const [primary] = source.source.checks;
    if (!primary) throw new Error('Missing primary fixture Check');
    const boundSource = { ...source, source: { ...source.source, checks: [{ ...primary, ...healthy }, primary] } };
    const projection = {
        source: { sourceInstanceId, subject: { kind: 'environment' as const, environmentId } },
        projection: {
            members: [{ automationId, triggerId, triggerRevision: 1 }],
            checks: [{ checkId: healthy.checkId, result: { status: 'up' as const, observedAt: 1 },
                history: { lastObservedAt: 1, uptimePercent: 100, days: [] } },
            { checkId, result: { status: 'down' as const, observedAt: 1 }, ...(history ? { history } : {}) }],
        },
    };
    return { environmentId, automationId, triggerId, sourceInstanceId, checkId, source: boundSource, projection, history };
}

it('batches multi-environment saved-check definition reads into one Environment inventory request in refresh and stopDefinitionChanges (W3-1)', async () => {
    const envs = ['env-a', 'env-b', 'env-c'] as const;
    // Available history on a different Check cannot stand in for the primary's missing history.
    const fixtures = envs.map((envId, idx) => buildFixture(envId, idx + 1, envId !== 'env-c'));
    const paused = { ...fixtures[0]!.source, automationId: 'auto-paused', triggerId: 'trigger-paused', enabled: false };
    const lifetime = { scope: { serverId: 'srv-batch', accountId: 'acct-1' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };

    readHealthResultProjectionsForSourcesMock.mockImplementation(async (_kv: unknown, sourceIds: readonly string[]) => {
        const map = new Map();
        for (const f of fixtures) {
            if (sourceIds.includes(f.sourceInstanceId)) map.set(f.sourceInstanceId, f.projection);
        }
        return map;
    });

    listWorkflowTriggerPageMock.mockImplementation(async (request: { healthSource?: { environmentId?: string; environmentIds?: readonly string[]; sourceInstanceIds?: readonly string[] } }) => {
        const hs = request.healthSource;
        const environmentIds = hs?.environmentIds;
        if (environmentIds) {
            return { healthSources: [...fixtures.map(f => f.source), paused].filter(({ source: { subject } }) =>
                subject.kind === 'environment' && environmentIds.includes(subject.environmentId)) };
        }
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
            for (const { environmentId: envId } of fixtures) {
                expect(snapshots.get(envId)?.pending).toBe(false);
                expect(snapshots.get(envId)?.observations).toHaveLength(2);
                expect(snapshots.get(envId)?.observations[0]?.environmentId).toBe(envId);
                expect(snapshots.get(envId)?.definitions.sources.map(source => source.automationId))
                    .toEqual(envId === 'env-a' ? ['auto-env-a', 'auto-paused'] : [`auto-${envId}`]);
                expect(snapshots.get(envId)?.definitions.sources[0]?.automationId).toBe(`auto-${envId}`);
            }
        });
        for (const { environmentId, history } of fixtures) {
            expect(snapshots.get(environmentId)?.primaryHistory).toEqual({ name: `Primary for ${environmentId}`, history });
        }

        // N=3 environments must fan in to 1 batched listWorkflowTriggerPage inventory request.
        expect(listWorkflowTriggerPageMock).toHaveBeenCalledTimes(1);
        expect(listWorkflowTriggerPageMock).toHaveBeenNthCalledWith(
            1,
            { healthSource: { environmentIds: envs } },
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
                    { healthSource: { environmentIds: envs } },
                    expect.objectContaining({ accountLifetime: lifetime }));
            }
        }
    } finally {
        for (const s of subs) s.dispose();
    }
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { healthResultCheckpointKey, healthResultProjectionSchema } from '@happier-dev/plugins-machine-services/health-results';
import type { AccountKvEntry } from '@happier-dev/plugin-sdk/storage';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import {
    workflowTriggerHealthSourceRevisionV1,
    type WorkflowTriggerHealthSourceV1,
} from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { DeploymentSavedCheckSnapshot } from './observeDeploymentSavedChecks';

const {
    listWorkflowTriggerPageMock,
    readCheckpointMock,
    ensureAvailabilityMock,
    availabilityState,
} = vi.hoisted(() => ({
    listWorkflowTriggerPageMock: vi.fn(),
    readCheckpointMock: vi.fn<(key: string) => Promise<AccountKvEntry | null>>(),
    ensureAvailabilityMock: vi.fn(),
    availabilityState: {
        admitted: false,
        listeners: new Set<() => void>(),
    },
}));

vi.mock('@/sync/domains/workflows/workflowTriggerActions', () => ({
    listWorkflowTriggerPage: listWorkflowTriggerPageMock,
}));

vi.mock('@/sync/api/plugins/data/activePluginAccountKvClient', () => ({
    createActivePluginAccountKvClient: (input: {
        pluginId: string;
        readAvailability: () => {
            readCurrentAccountKvCapability: (arg: { pluginId: string }) => { kind: string };
        };
    }) => ({
        async transaction<T>(operation: (snapshot: { get: typeof readCheckpointMock }) => Promise<T>) {
            const admission = input.readAvailability().readCurrentAccountKvCapability({ pluginId: input.pluginId });
            if (admission.kind !== 'available') {
                throw new Error('plugin_account_storage_unavailable');
            }
            return operation({ get: readCheckpointMock });
        },
    }),
}));

vi.mock('@/sync/api/plugins/data/pluginCollectionChangeWatch', () => ({
    registerActivePluginCollectionChangeWatch: () => ({ dispose() {} }),
}));

vi.mock('@/sync/domains/plugins/availability/projection', () => ({
    readPluginAccountAvailability: () => ({
        readCurrentAccountKvCapability: () =>
            availabilityState.admitted
                ? { kind: 'available' as const, availabilityCursor: 1 }
                : { kind: 'unavailable' as const, reason: 'availability_unavailable' as const },
        subscribe: (listener: () => void) => {
            availabilityState.listeners.add(listener);
            return () => {
                availabilityState.listeners.delete(listener);
            };
        },
    }),
    ensureAddressedPluginAccountAvailability: ensureAvailabilityMock,
}));

const { observeDeploymentSavedChecks } = await import('./observeDeploymentSavedChecks');

afterEach(() => {
    listWorkflowTriggerPageMock.mockReset();
    readCheckpointMock.mockReset().mockResolvedValue(null);
    ensureAvailabilityMock.mockReset();
    availabilityState.admitted = false;
    availabilityState.listeners.clear();
});

function createDegradedFixture(environmentId: string) {
    const automationId = `auto-${environmentId}`;
    const triggerId = '33333333-3333-4333-8333-333333333301' as WorkflowTriggerHealthSourceV1['triggerId'];
    const sourceInstanceId = createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId });
    const checkId = 'harbor-arrival-p95';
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
                name: 'Harbor arrival p95',
                kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
                binding: { kind: 'healthCheck' },
                config: { endpoint: 'https://harbor.test/health', expectStatus: 200 },
                periodMs: 300_000,
                consecutiveFailuresBeforeAlerting: 1,
            }],
        },
    };
    const checkpoint = {
        source: { sourceInstanceId, subject: source.source.subject },
        current: healthResultProjectionSchema.parse({
            v: 1,
            members: [{ automationId, triggerId, triggerRevision: 1, sourceSelectorId: 'environment-check' }],
            checks: [{ checkId, result: { status: 'down', observedAt: 1, evidence: { v: 1, items: [{
                source: { kind: 'alert', label: 'HTTP' }, author: { kind: 'process' }, text: 'Unavailable',
            }] } } }],
        }),
    };
    return { environmentId, sourceInstanceId, source, checkpoint };
}

function storeCheckpoint(fixture: ReturnType<typeof createDegradedFixture>) {
    readCheckpointMock.mockImplementation(async (key) =>
        key === healthResultCheckpointKey(fixture.sourceInstanceId) ? { value: fixture.checkpoint, version: 1 } : null);
}

describe('observeDeploymentSavedChecks availability hydration', () => {
    it('hydrates health-check plugin availability on a cold phone-only Apps load when no other surface demanded it', async () => {
        const fixture = createDegradedFixture('env-harbor-prod');
        const lifetime = {
            scope: { serverId: 'srv-phone', accountId: 'acct-phone' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };

        ensureAvailabilityMock.mockImplementation(async (_lifetime: unknown, pluginId: string) => {
            expect(pluginId).toBe(HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1);
            availabilityState.admitted = true;
            for (const listener of availabilityState.listeners) listener();
        });

        storeCheckpoint(fixture);

        listWorkflowTriggerPageMock.mockResolvedValue({ healthSources: [fixture.source] });

        let latest: DeploymentSavedCheckSnapshot | undefined;
        const sub = observeDeploymentSavedChecks(lifetime, fixture.environmentId, snap => {
            latest = snap;
        });

        try {
            await vi.waitFor(() => {
                expect(latest?.pending).toBe(false);
                expect(latest?.observations).toHaveLength(1);
            });
            expect(ensureAvailabilityMock).toHaveBeenCalledTimes(1);
            expect(ensureAvailabilityMock).toHaveBeenCalledWith(lifetime, HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, { signal: expect.any(AbortSignal) });
            expect(latest?.observations[0]).toMatchObject({
                environmentId: fixture.environmentId,
                name: 'Harbor arrival p95',
                status: 'down',
            });
        } finally {
            sub.dispose();
        }
    });

    it('skips availability hydration when the health-check plugin KV capability is already admitted', async () => {
        availabilityState.admitted = true;
        const fixture = createDegradedFixture('env-warm-prod');
        const lifetime = {
            scope: { serverId: 'srv-warm', accountId: 'acct-warm' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };

        storeCheckpoint(fixture);
        listWorkflowTriggerPageMock.mockResolvedValue({ healthSources: [fixture.source] });

        let latest: DeploymentSavedCheckSnapshot | undefined;
        const sub = observeDeploymentSavedChecks(lifetime, fixture.environmentId, snap => {
            latest = snap;
        });

        try {
            await vi.waitFor(() => {
                expect(latest?.pending).toBe(false);
                expect(latest?.observations).toHaveLength(1);
            });
            expect(ensureAvailabilityMock).not.toHaveBeenCalled();
        } finally {
            sub.dispose();
        }
    });

    it('settles cleanly when availability hydration fails and recovers when availability later publishes', async () => {
        const fixture = createDegradedFixture('env-recover-prod');
        const lifetime = {
            scope: { serverId: 'srv-recover', accountId: 'acct-recover' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };

        ensureAvailabilityMock.mockRejectedValueOnce(new Error('network_offline'));
        storeCheckpoint(fixture);
        listWorkflowTriggerPageMock.mockResolvedValue({ healthSources: [fixture.source] });

        let latest: DeploymentSavedCheckSnapshot | undefined;
        const sub = observeDeploymentSavedChecks(lifetime, fixture.environmentId, snap => {
            latest = snap;
        });

        try {
            await vi.waitFor(() => {
                expect(latest?.pending).toBe(false);
                expect(latest?.observations).toEqual([]);
            });
            expect(latest?.resultFailure).toMatchObject({ message: 'network_offline' });

            // Later, availability publishes for the health-check plugin.
            availabilityState.admitted = true;
            for (const listener of availabilityState.listeners) listener();

            await vi.waitFor(() => {
                expect(latest?.observations).toHaveLength(1);
            });
            expect(latest?.observations[0]).toMatchObject({
                environmentId: fixture.environmentId,
                name: 'Harbor arrival p95',
                status: 'down',
            });
            expect(latest?.resultFailure).toBeUndefined();
        } finally {
            sub.dispose();
        }
    });

    it('takes a check the Home runs from its definition: no computer keeps results of it', async () => {
        availabilityState.admitted = true;
        const { environmentId, sourceInstanceId, source } = createDegradedFixture('env-home-check');
        const lifetime = { scope: { serverId: 'srv-home', accountId: 'acct-home' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const homeCheck = { automationId: 'home-check', triggerId: source.triggerId, enabled: true, source: source.source };
        listWorkflowTriggerPageMock.mockResolvedValue({ healthSources: [], homeHealthChecks: [homeCheck] });
        let latest: DeploymentSavedCheckSnapshot | undefined;
        const sub = observeDeploymentSavedChecks(lifetime, environmentId, snap => { latest = snap; });
        try {
            await vi.waitFor(() => expect(latest?.pending).toBe(false));
            expect(latest?.observations).toEqual([]);
            const looked = async (check: object) => {
                listWorkflowTriggerPageMock.mockResolvedValue({ healthSources: [], homeHealthChecks: [{ ...homeCheck, ...check }] });
                publishHomeAccountChange('srv-home', ['home-check'], { workflowTriggersAffect: true,
                    deploymentSavedCheckEnvironmentIds: [environmentId] });
            };
            await looked({ result: { status: 'down', observedAt: 5 } });
            await vi.waitFor(() => expect(latest?.observations).toEqual([{ environmentId, sourceInstanceId, automationId: 'home-check',
                triggerId: source.triggerId, checkId: 'harbor-arrival-p95', name: 'Harbor arrival p95', status: 'down' }]));
            expect(latest?.resultFailure).toBeUndefined();
            // A paused check says nothing about Health.
            await looked({ enabled: false, result: { status: 'down', observedAt: 5 } });
            await vi.waitFor(() => expect(latest?.observations).toEqual([]));
        } finally {
            sub.dispose();
        }
    });

    it('reports no failure for an Environment without checks, whose results nobody can miss', async () => {
        const lifetime = {
            scope: { serverId: 'srv-none', accountId: 'acct-none' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        ensureAvailabilityMock.mockRejectedValue(new Error('network_offline'));
        listWorkflowTriggerPageMock.mockResolvedValue({ healthSources: [] });
        let latest: DeploymentSavedCheckSnapshot | undefined;
        const sub = observeDeploymentSavedChecks(lifetime, 'env-without-checks', snap => { latest = snap; });
        try {
            await vi.waitFor(() => expect(latest?.pending).toBe(false));
            expect(latest?.resultFailure).toBeUndefined();
        } finally {
            sub.dispose();
        }
    });
});

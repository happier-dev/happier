import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Tx } from '@/storage/inTx';

const state = vi.hoisted(() => ({
    serverIdentityReads: 0,
    materializationLookups: 0,
    projectionBatchCalls: 0,
    publishBatchCalls: [] as Array<Array<{ current?: unknown }>>,
    afterTxCallbacks: [] as Array<() => void>,
    automationsById: new Map<string, any>(),
}));

vi.mock('@/storage/inTx', async original => ({
    ...await original<typeof import('@/storage/inTx')>(),
    afterTx: (_tx: unknown, fn: () => void) => {
        state.afterTxCallbacks.push(fn);
    },
}));

vi.mock('@/app/workflows/acquireWorkflowPublicationLocksInTx', () => ({
    acquireWorkflowPublicationLocksInTx: vi.fn(async () => undefined),
}));

vi.mock('@/app/serverIdentity/serverIdentity', () => ({
    readCurrentServerIdentityId: vi.fn(async () => {
        state.serverIdentityReads += 1;
        return 'srv-1';
    }),
}));

vi.mock('@/app/plugins/availability/claimableMaterializations', () => ({
    resolveCurrentClaimablePluginMachineMaterializationsTx: vi.fn(async ({ pluginId }: { pluginId: string }) => {
        state.materializationLookups += 1;
        return [{
            pluginId,
            materializationId: `mat-${pluginId}`,
            version: '1.0.0',
        }];
    }),
}));

vi.mock('./automationEnabledTransition', () => ({
    ensureAutomationEventCatalogStateTx: vi.fn(async () => undefined),
}));

vi.mock('./automationChangePublisher', () => ({
    emitAutomationAssignmentUpdated: vi.fn(),
}));

vi.mock('@/app/changes/markAccountChanged', () => ({
    markAccountProjectionChanges: vi.fn(async (_tx: unknown, _kind: string, recipientsByEntity: Map<string, readonly string[]>) => {
        state.projectionBatchCalls += 1;
        const result: Array<{ accountId: string; resolveCursor: () => number }> = [];
        for (const entityId of [...recipientsByEntity.keys()].sort()) {
            for (const accountId of recipientsByEntity.get(entityId) ?? []) {
                result.push({ accountId, resolveCursor: () => 42 });
            }
        }
        return result;
    }),
}));

vi.mock('./automationSharedWorkflowSummaries', () => ({
    markSharedWorkflowTriggerSummariesChangedInTx: vi.fn(async () => undefined),
    publishAutomationMutationsBatchInTx: vi.fn(async (_tx: unknown, batch: Array<{ current?: unknown }>) => {
        state.publishBatchCalls.push(batch);
    }),
}));

vi.mock('./automationCrudService', () => ({
    emitAutomationAssignmentMutationAfterTx: vi.fn(),
}));

import { reassignDeploymentEnvironmentAutomationsInTx } from './automationDeploymentController';

afterEach(() => {
    state.serverIdentityReads = 0;
    state.materializationLookups = 0;
    state.projectionBatchCalls = 0;
    state.publishBatchCalls = [];
    state.afterTxCallbacks = [];
    state.automationsById.clear();
});

describe('reassignDeploymentEnvironmentAutomationsInTx R3-4 + W88-P6 cost contract', () => {
    it('hoists loop-invariant Machine + ServerIdentity reads, memoizes materialization lookups, and batches Automation load/update/publication', async () => {
        const accountId = 'acct-1';
        const environmentId = 'env-1';
        const oldMachineId = 'machine-old';
        const newMachineId = 'machine-new';
        const newInstallationId = 'install-new';
        const observationTemplate = JSON.stringify({ kind: 'observationOnly', templateVersion: 1 });
        const baseDate = new Date('2026-11-29T00:00:00.000Z');

        const automationIds = ['auto-1', 'auto-2', 'auto-3'];
        for (const id of automationIds) {
            state.automationsById.set(id, {
                id,
                accountId,
                enabled: true,
                deletedAt: null,
                workflowDefinitionId: null,
                deploymentEnvironmentId: environmentId,
                templateVersion: 1,
                templateCiphertext: observationTemplate,
                updatedAt: baseDate,
                assignments: [],
                triggers: [
                    {
                        id: `${id}-t1`,
                        kind: 'pluginEvent',
                        observationTransport: 'checkpointedPull',
                        eventPluginId: 'happier.github',
                        eventLocalId: 'pullRequestUpdated',
                        sourceContractVersion: 1,
                        watcherMachineId: oldMachineId,
                        watcherMachineInstallationId: 'install-old',
                        watcherPluginId: 'happier.github',
                        watcherMaterializationId: 'mat-old',
                        updatedAt: baseDate,
                    },
                    {
                        id: `${id}-t2`,
                        kind: 'pluginEvent',
                        observationTransport: 'checkpointedPull',
                        eventPluginId: 'happier.github',
                        eventLocalId: 'issueUpdated',
                        sourceContractVersion: 1,
                        watcherMachineId: oldMachineId,
                        watcherMachineInstallationId: 'install-old',
                        watcherPluginId: 'happier.github',
                        watcherMaterializationId: 'mat-old',
                        updatedAt: baseDate,
                    },
                ],
            });
        }

        let machineReads = 0;
        let triggerUpdates = 0;
        let automationFindManyCalls = 0;
        let automationUpdateManyCalls = 0;
        const tx = {
            automation: {
                findMany: vi.fn(async (args?: { where?: { id?: { in?: string[] } } }) => {
                    automationFindManyCalls += 1;
                    if (args?.where?.id?.in) {
                        return args.where.id.in.map((id) => structuredClone(state.automationsById.get(id)));
                    }
                    return automationIds.map((id) => ({ id, accountId }));
                }),
                updateMany: vi.fn(async (args?: { where?: { OR?: unknown[] } }) => {
                    automationUpdateManyCalls += 1;
                    return { count: args?.where?.OR?.length ?? 1 };
                }),
            },
            machine: {
                findUnique: vi.fn(async () => {
                    machineReads += 1;
                    return { installationId: newInstallationId };
                }),
            },
            automationTrigger: {
                update: vi.fn(async () => {
                    triggerUpdates += 1;
                    return {};
                }),
            },
        } as unknown as Tx;

        await reassignDeploymentEnvironmentAutomationsInTx(tx, accountId, environmentId, newMachineId);

        expect(triggerUpdates).toBe(6);
        expect(machineReads).toBe(1);
        expect(state.serverIdentityReads).toBe(1);
        expect(state.materializationLookups).toBe(1);
        expect(automationFindManyCalls).toBe(2);
        expect(automationUpdateManyCalls).toBe(1);
        expect(state.projectionBatchCalls).toBe(1);
        expect(state.publishBatchCalls).toHaveLength(1);
        expect(state.publishBatchCalls[0]).toHaveLength(automationIds.length);
        for (const call of state.publishBatchCalls[0]!) {
            const current = call.current as { triggers: Array<{ watcherMachineId: string; watcherMachineInstallationId: string }> };
            expect(current.triggers.every((t) => t.watcherMachineId === newMachineId && t.watcherMachineInstallationId === newInstallationId)).toBe(true);
        }
    });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Tx } from '@/storage/inTx';

const state = vi.hoisted(() => ({
    loadAutomationCalls: 0,
    serverIdentityReads: 0,
    materializationLookups: 0,
    markAutomationChangedCalls: [] as Array<{ automationId: string; current: unknown }>,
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

vi.mock('./automationCrudService', () => ({
    loadAutomationTx: vi.fn(async (_tx: unknown, params: { automationId: string }) => {
        state.loadAutomationCalls += 1;
        const row = state.automationsById.get(params.automationId);
        return row ? structuredClone(row) : null;
    }),
    markAutomationChangedTx: vi.fn(async (_tx: unknown, params: { automationId: string; publication?: { current: unknown } }) => {
        state.markAutomationChangedCalls.push({
            automationId: params.automationId,
            current: params.publication?.current,
        });
        return { resolveCursor: () => 42 };
    }),
    emitAutomationAssignmentMutationAfterTx: vi.fn(),
}));

import { reassignDeploymentEnvironmentAutomationsInTx } from './automationDeploymentController';

afterEach(() => {
    state.loadAutomationCalls = 0;
    state.serverIdentityReads = 0;
    state.materializationLookups = 0;
    state.markAutomationChangedCalls = [];
    state.afterTxCallbacks = [];
    state.automationsById.clear();
});

describe('reassignDeploymentEnvironmentAutomationsInTx R3-4 cost contract', () => {
    it('hoists loop-invariant Machine + ServerIdentity reads, memoizes materialization lookups, and avoids second loadAutomationTx per row', async () => {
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
        const tx = {
            automation: {
                findMany: vi.fn(async () => automationIds.map((id) => ({ id, accountId }))),
                updateMany: vi.fn(async () => ({ count: 1 })),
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
        expect(state.loadAutomationCalls).toBe(automationIds.length);
        expect(state.markAutomationChangedCalls).toHaveLength(automationIds.length);
        for (const call of state.markAutomationChangedCalls) {
            const current = call.current as { triggers: Array<{ watcherMachineId: string; watcherMachineInstallationId: string }> };
            expect(current.triggers.every((t) => t.watcherMachineId === newMachineId && t.watcherMachineInstallationId === newInstallationId)).toBe(true);
        }
    });
});

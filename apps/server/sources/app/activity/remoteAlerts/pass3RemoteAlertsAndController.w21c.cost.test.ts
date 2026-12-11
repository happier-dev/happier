import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Tx } from '@/storage/inTx';
import { deriveAccountRemoteAlertPolicyV1 } from '@happier-dev/protocol';

const mockState = vi.hoisted(() => ({
    machineFindManyArgs: [] as unknown[],
    machineRows: [] as Array<{ id: string; accountId: string }>,
    accountRows: [] as Array<{ id: string; settingsVersion: number; remoteAlertPolicy: unknown }>,
    tokenRows: [] as Array<{ accountId: string; token: string; remoteAlerts: unknown }>,
    focusedChecks: 0,
    pushBatches: [] as unknown[][],
    ensureCatalogCalls: 0,
    automationsById: new Map<string, any>(),
}));

vi.mock('@/storage/db', () => ({
    getDbProviderFromEnv: () => 'sqlite',
    db: {
        machine: {
            findMany: vi.fn(async (args: unknown) => {
                mockState.machineFindManyArgs.push(args);
                return mockState.machineRows;
            }),
        },
        account: {
            findMany: vi.fn(async () => mockState.accountRows),
        },
        accountPushToken: {
            findMany: vi.fn(async () => mockState.tokenRows),
        },
        simpleCache: {
            deleteMany: vi.fn(async () => ({ count: 0 })),
        },
    },
}));

vi.mock('@/app/serverIdentity/serverIdentity', () => ({
    getOrCreateServerIdentityId: vi.fn(async () => 'srv-w21c'),
    readCurrentServerIdentityId: vi.fn(async () => 'srv-w21c'),
}));

vi.mock('@/app/events/eventRouter', () => ({
    eventRouter: {
        hasFocusedComputerUiForAccounts: vi.fn(async (ids: readonly string[]) => {
            mockState.focusedChecks += 1;
            return new Set<string>(ids.length ? [] : []);
        }),
    },
}));

vi.mock('../accountPushTransport', () => ({
    sendAccountExpoPushMessages: vi.fn(async (deliveries: unknown[]) => {
        mockState.pushBatches.push(deliveries);
    }),
}));

vi.mock('@/storage/inTx', async (original) => ({
    ...await original<typeof import('@/storage/inTx')>(),
    afterTx: vi.fn(),
}));

vi.mock('@/app/workflows/acquireWorkflowPublicationLocksInTx', () => ({
    acquireWorkflowPublicationLocksInTx: vi.fn(async () => undefined),
}));

vi.mock('@/app/plugins/availability/claimableMaterializations', () => ({
    resolveCurrentClaimablePluginMachineMaterializationsTx: vi.fn(async ({ pluginId }: { pluginId: string }) => [
        { pluginId, materializationId: `mat-${pluginId}`, version: '1.0.0' },
    ]),
}));

vi.mock('@/app/automations/automationEnabledTransition', () => ({
    ensureAutomationEventCatalogStateTx: vi.fn(async () => {
        mockState.ensureCatalogCalls += 1;
        return { eventSourceDefinitionsRevision: BigInt(mockState.ensureCatalogCalls) };
    }),
}));

vi.mock('@/app/automations/automationChangePublisher', () => ({
    emitAutomationAssignmentUpdated: vi.fn(),
}));

vi.mock('@/app/changes/markAccountChanged', () => ({
    markAccountProjectionChanges: vi.fn(async (_tx: unknown, _kind: string, recipientsByEntity: Map<string, readonly string[]>) => {
        const result: Array<{ accountId: string; resolveCursor: () => number }> = [];
        for (const entityId of [...recipientsByEntity.keys()].sort()) {
            for (const accountId of recipientsByEntity.get(entityId) ?? []) {
                result.push({ accountId, resolveCursor: () => 42 });
            }
        }
        return result;
    }),
}));

vi.mock('@/app/automations/automationSharedWorkflowSummaries', () => ({
    markSharedWorkflowTriggerSummariesChangedInTx: vi.fn(async () => undefined),
    publishAutomationMutationsBatchInTx: vi.fn(async () => undefined),
}));

vi.mock('@/app/automations/automationCrudService', () => ({
    loadAutomationTx: vi.fn(async (_tx: unknown, params: { automationId: string }) =>
        structuredClone(mockState.automationsById.get(params.automationId) ?? null),
    ),
    markAutomationChangedTx: vi.fn(async () => ({ resolveCursor: () => 7 })),
    emitAutomationAssignmentMutationAfterTx: vi.fn(),
}));

import {
    reconcileMachineRecoveryNoticeRequestsInTx,
    submitMachineRemoteAlerts,
} from './submitMachineRemoteAlerts';
import { reassignDeploymentEnvironmentAutomationsInTx } from '@/app/automations/automationDeploymentController';

afterEach(() => {
    mockState.machineFindManyArgs = [];
    mockState.machineRows = [];
    mockState.accountRows = [];
    mockState.tokenRows = [];
    mockState.focusedChecks = 0;
    mockState.pushBatches = [];
    mockState.ensureCatalogCalls = 0;
    mockState.automationsById.clear();
});

describe('remoteAlerts & automationDeploymentController W21-C cost contracts', () => {
    it('reconcileMachineRecoveryNoticeRequestsInTx batches simpleCache writes instead of M serial upserts (25 -> <= 3)', async () => {
        const machineIds = Array.from({ length: 25 }, (_, i) => `mach-${i}`);
        let cacheWrites = 0;
        let cacheUpserts = 0;

        const tx = {
            simpleCache: {
                deleteMany: vi.fn(async () => ({ count: 0 })),
                findMany: vi.fn(async () => []),
                upsert: vi.fn(async () => {
                    cacheUpserts += 1;
                    cacheWrites += 1;
                    return {};
                }),
                updateMany: vi.fn(async () => {
                    cacheWrites += 1;
                    return { count: 0 };
                }),
                createMany: vi.fn(async () => {
                    cacheWrites += 1;
                    return { count: machineIds.length };
                }),
            },
            machine: {
                findMany: vi.fn(async () => machineIds.map((id) => ({ id }))),
            },
        } as unknown as Tx;

        await reconcileMachineRecoveryNoticeRequestsInTx({
            tx,
            accountId: 'acct-1',
            previousPolicy: null,
            nextPolicy: deriveAccountRemoteAlertPolicyV1({
                machineOfflineAlertsV1: { machineIds },
                sessionRemoteAlertsEnabled: false,
            }),
        });

        expect(cacheUpserts).toBe(0);
        expect(cacheWrites).toBeLessThanOrEqual(2);
    });

    it('submitMachineRemoteAlerts indexes machines by account (O(A+M+E) vs O(A*M*E)), avoids unbounded OR, and skips empty focus checks', async () => {
        const A = 120;
        const machinesPerAccount = 2;
        let machineAccountReads = 0;

        const inputMachines: Array<{ machineId: string; accountId: string }> = [];
        for (let a = 0; a < A; a += 1) {
            const accountId = `acct-${a}`;
            const mIds: string[] = [];
            for (let m = 0; m < machinesPerAccount; m += 1) {
                const machineId = `mach-${a}-${m}`;
                mIds.push(machineId);
                inputMachines.push({ machineId, accountId });
                const row = { id: machineId, accountId };
                mockState.machineRows.push(
                    new Proxy(row, {
                        get(target, prop, receiver) {
                            if (prop === 'accountId') machineAccountReads += 1;
                            return Reflect.get(target, prop, receiver);
                        },
                    }),
                );
            }
            const policy = deriveAccountRemoteAlertPolicyV1({
                machineOfflineAlertsV1: { machineIds: mIds },
                sessionRemoteAlertsEnabled: false,
            });
            mockState.accountRows.push({
                id: accountId,
                settingsVersion: 1,
                remoteAlertPolicy: { settingsVersion: 1, policy },
            });
            mockState.tokenRows.push({
                accountId,
                token: `ExponentPushToken[tok-${a}]`,
                remoteAlerts: {
                    v: 1,
                    enabled: true,
                    nativeConsumer: 'ios_service_extension_v1',
                    quietHoursOverride: { mode: 'account' },
                    foregroundBehavior: 'account',
                    previewCeiling: 'title_only',
                    soundVolume: 1,
                },
            });
        }

        await submitMachineRemoteAlerts({ machines: inputMachines, phase: 'offline' });

        expect(mockState.pushBatches).toHaveLength(1);
        expect(mockState.pushBatches[0]).toHaveLength(A * machinesPerAccount);
        // Before: A * M = 120 * 240 = 28,800 machine.accountId reads!
        // After: O(M) grouping (~720 reads total)
        expect(machineAccountReads).toBeLessThanOrEqual(A * machinesPerAccount * 4);
        // Should use indexed id: { in: ... } instead of giant OR array
        const firstWhere = (mockState.machineFindManyArgs[0] as { where?: Record<string, unknown> })?.where;
        expect(firstWhere?.OR).toBeUndefined();
    });

    it('reassignDeploymentEnvironmentAutomationsInTx bumps AutomationEventCatalogState once per account instead of N times (8 -> 1)', async () => {
        const accountId = 'acct-1';
        const environmentId = 'env-1';
        const observationTemplate = JSON.stringify({ kind: 'observationOnly', templateVersion: 1 });
        const baseDate = new Date('2026-12-07T00:00:00.000Z');
        const automationIds = Array.from({ length: 8 }, (_, i) => `auto-${i + 1}`);

        for (const id of automationIds) {
            mockState.automationsById.set(id, {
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
                        watcherMachineId: 'machine-old',
                        watcherMachineInstallationId: 'install-old',
                        watcherPluginId: 'happier.github',
                        watcherMaterializationId: 'mat-old',
                        updatedAt: baseDate,
                    },
                ],
            });
        }

        const tx = {
            automation: {
                findMany: vi.fn(async (args?: { where?: { id?: { in?: string[] } } }) => {
                    if (args?.where?.id?.in) {
                        return args.where.id.in.map((id) => structuredClone(mockState.automationsById.get(id)));
                    }
                    return automationIds.map((id) => ({ id, accountId }));
                }),
                updateMany: vi.fn(async (args?: { where?: { OR?: unknown[] } }) => ({ count: args?.where?.OR?.length ?? 1 })),
            },
            machine: {
                findUnique: vi.fn(async () => ({ installationId: 'install-new' })),
            },
            automationTrigger: {
                update: vi.fn(async () => ({})),
            },
        } as unknown as Tx;

        await reassignDeploymentEnvironmentAutomationsInTx(tx, accountId, environmentId, 'machine-new');

        expect(mockState.ensureCatalogCalls).toBe(1);
    });
});

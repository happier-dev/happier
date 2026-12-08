import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
} from '@happier-dev/protocol';
import type { Tx } from '@/storage/inTx';

const state = vi.hoisted(() => ({
    currentTx: null as unknown as Tx,
    publicationLocks: 0,
    accountFenceCalls: 0,
    serverIdentityReads: 0,
    scheduleCursorCalls: 0,
    admitRunCalls: [] as Array<Record<string, unknown>>,
    afterTxCallbacks: [] as Array<() => void>,
}));

vi.mock('@/storage/db', () => ({
    db: {
        $transaction: async <T>(fn: (tx: Tx) => Promise<T>) => await fn(state.currentTx),
    },
}));

vi.mock('@/storage/inTx', async original => ({
    ...await original<typeof import('@/storage/inTx')>(),
    inTx: async <T>(fn: (tx: Tx) => Promise<T>) => await fn(state.currentTx),
    afterTx: (_tx: unknown, fn: () => void) => {
        state.afterTxCallbacks.push(fn);
    },
}));

vi.mock('@/app/workflows/acquireWorkflowPublicationLocksInTx', () => ({
    acquireWorkflowPublicationLocksInTx: vi.fn(async () => {
        state.publicationLocks += 1;
    }),
}));

vi.mock('@/app/encryption/accountEncryptionTransition', async original => ({
    ...await original<typeof import('@/app/encryption/accountEncryptionTransition')>(),
    acquireAccountEncryptionTransitionFenceInTx: vi.fn(async () => {
        state.accountFenceCalls += 1;
        return {
            status: 'ready' as const,
            account: {
                version: 1,
                contentKeyFingerprint: null,
                currentness: { encryptionMode: 'plain' as const },
            },
        };
    }),
}));

vi.mock('@/app/serverIdentity/serverIdentity', () => ({
    readCurrentServerIdentityId: vi.fn(async () => {
        state.serverIdentityReads += 1;
        return 'srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    }),
    getOrCreateServerIdentityId: vi.fn(async () => 'srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
}));

vi.mock('./automationRunQueueService', async original => ({
    ...await original<typeof import('./automationRunQueueService')>(),
    ensureAutomationScheduleCursorsTx: vi.fn(async () => {
        state.scheduleCursorCalls += 1;
    }),
}));

vi.mock('./automationRunAdmissionService', async original => {
    const mod = await original<typeof import('./automationRunAdmissionService')>();
    return {
        ...mod,
        admitAutomationRunTx: vi.fn(async (params: Record<string, unknown>) => {
            state.admitRunCalls.push(params);
            return {
                kind: 'admitted',
                run: { id: 'run-manual-1', state: 'queued' },
            };
        }),
    };
});

vi.mock('./automationDeploymentEnvironment', async original => ({
    ...await original<typeof import('./automationDeploymentEnvironment')>(),
    admitAutomationDeploymentEnvironmentInTx: vi.fn(async () => null),
    admitAutomationDeploymentMutationInTx: vi.fn(async () => undefined),
    lockAutomationDeploymentEnvironmentInTx: vi.fn(async () => undefined),
}));

vi.mock('./automationEnabledTransition', () => ({
    applyAutomationEnabledTransitionTx: vi.fn(async () => undefined),
    ensureAutomationEventCatalogStateTx: vi.fn(async () => undefined),
}));

vi.mock('@/app/changes/markAccountChanged', () => ({
    markAccountChanged: vi.fn(async () => ({ resolveCursor: () => 1 })),
    beforeAccountChangePublication: vi.fn(),
}));

vi.mock('./automationSharedWorkflowSummaries', () => ({
    markSharedWorkflowTriggerSummaryChangedInTx: vi.fn(async () => undefined),
    publishAutomationMutationInTx: vi.fn(async () => undefined),
    publishRaisedAutomationRuleCapInTx: vi.fn(async () => undefined),
}));

vi.mock('./automationChangePublisher', () => ({
    emitAutomationAssignmentUpdated: vi.fn(),
    emitAutomationDelete: vi.fn(),
    emitAutomationUpsert: vi.fn(),
    publishAutomationMutationInTx: vi.fn(async () => undefined),
    publishRaisedAutomationRuleCapInTx: vi.fn(async () => undefined),
}));

import {
    deleteAutomationTx,
    runAutomationNow,
    updateAutomation,
} from './automationCrudService';

function makeWorkflowRecipe(templateVersion: number) {
    return {
        v: 2 as const,
        templateVersion,
        triggerEvidence: null,
        workflow: {
            t: 'plain' as const,
            v: {
                workspace: { directory: '/repo' },
                executionTarget: { kind: 'session' as const },
                inlineDefinition: {
                    version: 1 as const,
                    blocks: [{
                        kind: 'action' as const,
                        id: 'notice',
                        actionId: 'notifications.notify_me',
                        input: { message: { kind: 'literal' as const, value: 'hello' } },
                    }],
                },
            },
        },
    };
}

afterEach(() => {
    state.publicationLocks = 0;
    state.accountFenceCalls = 0;
    state.serverIdentityReads = 0;
    state.scheduleCursorCalls = 0;
    state.admitRunCalls = [];
    state.afterTxCallbacks = [];
});

describe('automationCrudService R3-2 cost contract', () => {
    it('updateAutomation acquires Account fence once, issues 0 redundant Account reads, hoists ServerIdentity read, and skips schedule cursor scan when 0 schedule triggers', async () => {
        const accountId = 'acct-crud-r3';
        const automationId = 'auto-crud-r3';
        const now = new Date('2026-11-29T00:00:00.000Z');
        const initialSerialized = serializeAutomationStoredWorkflowDefinitionRecipeV2(makeWorkflowRecipe(1));
        if (initialSerialized.kind !== 'available') throw new Error('Expected valid workflow recipe');

        const existingRow = {
            id: automationId,
            accountId,
            name: 'Workflow',
            description: null,
            enabled: true,
            targetType: null,
            workflowDefinitionId: null,
            scopeSessionId: null,
            templateVersion: 1,
            templateCiphertext: initialSerialized.serialized,
            deploymentEnvironmentId: null,
            deploymentPreviewRole: null,
            managedTargetIndexed: true,
            managedTargetHomeId: null,
            managedTargetManagedId: null,
            priority: 'normal',
            maxConcurrentRuns: null,
            deletedAt: null,
            createdAt: now,
            updatedAt: now,
            assignments: [{ machineId: 'machine-1', enabled: true, priority: 0, updatedAt: now }],
            triggers: [
                {
                    id: 't-1',
                    automationId,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    deletedAt: null,
                    scheduleKind: null,
                    scheduleExpr: null,
                    everyMs: null,
                    timezone: null,
                    nextRunAt: null,
                    remainingOccurrences: null,
                    sourceSessionId: null,
                    sourceRunId: null,
                    eventPluginId: null,
                    eventLocalId: null,
                    sourceSelectorId: null,
                    sourceContractVersion: null,
                    observationTransport: null,
                    observationStartsAt: null,
                    webhookEndpointId: null,
                    watcherMachineId: null,
                    watcherMachineInstallationId: null,
                    watcherPluginId: null,
                    watcherMaterializationId: null,
                    definitionEnvelope: null,
                    sessionLifecycleEventsJson: JSON.stringify(['sessionStarted']),
                    sessionLifecycleFilterJson: null,
                    sessionLifecyclePolicyKind: 'everyMatch',
                    sessionLifecycleIdleMs: null,
                    sessionLifecycleTargetKind: null,
                    sessionLifecycleTargetSessionId: null,
                    sessionLifecycleTargetMachineId: null,
                    sessionLifecycleTargetDirectory: null,
                    sessionLifecycleTargetPluginId: null,
                    sessionLifecycleTargetSubjectKind: null,
                    sessionLifecycleTargetSubjectKey: null,
                    consentForAutomationId: null,
                    consentForTriggerId: null,
                    consentedWorkflowRevision: null,
                    createdAt: now,
                    updatedAt: now,
                },
                {
                    id: 't-2',
                    automationId,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    deletedAt: null,
                    scheduleKind: null,
                    scheduleExpr: null,
                    everyMs: null,
                    timezone: null,
                    nextRunAt: null,
                    remainingOccurrences: null,
                    sourceSessionId: null,
                    sourceRunId: null,
                    eventPluginId: null,
                    eventLocalId: null,
                    sourceSelectorId: null,
                    sourceContractVersion: null,
                    observationTransport: null,
                    observationStartsAt: null,
                    webhookEndpointId: null,
                    watcherMachineId: null,
                    watcherMachineInstallationId: null,
                    watcherPluginId: null,
                    watcherMaterializationId: null,
                    definitionEnvelope: null,
                    sessionLifecycleEventsJson: JSON.stringify(['sessionArchived']),
                    sessionLifecycleFilterJson: null,
                    sessionLifecyclePolicyKind: 'everyMatch',
                    sessionLifecycleIdleMs: null,
                    sessionLifecycleTargetKind: null,
                    sessionLifecycleTargetSessionId: null,
                    sessionLifecycleTargetMachineId: null,
                    sessionLifecycleTargetDirectory: null,
                    sessionLifecycleTargetPluginId: null,
                    sessionLifecycleTargetSubjectKind: null,
                    sessionLifecycleTargetSubjectKey: null,
                    consentForAutomationId: null,
                    consentForTriggerId: null,
                    consentedWorkflowRevision: null,
                    createdAt: now,
                    updatedAt: now,
                },
            ],
        };

        let accountFindUniqueCalls = 0;

        state.currentTx = {
            $queryRaw: vi.fn(async () => []),
            account: {
                findUnique: vi.fn(async () => {
                    accountFindUniqueCalls += 1;
                    return {
                        seq: 1,
                        publicKey: 'pk',
                        encryptionMode: 'plain',
                        contentPublicKey: null,
                        contentPublicKeySig: null,
                    };
                }),
            },
            automation: {
                findFirst: vi.fn(async () => existingRow),
                updateMany: vi.fn(async () => ({ count: 1 })),
            },
        } as unknown as Tx;

        const updated = await updateAutomation({
            accountId,
            automationId,
            input: {
                name: 'Renamed Workflow',
                executionRecipe: makeWorkflowRecipe(2),
            },
        });

        expect(updated).not.toBeNull();
        expect(state.accountFenceCalls).toBe(1);
        expect(accountFindUniqueCalls).toBe(0);
        expect(state.serverIdentityReads).toBe(1);
        expect(state.scheduleCursorCalls).toBe(0);
    });

    it('runAutomationNow acquires workflow publication locks once', async () => {
        state.currentTx = {} as unknown as Tx;

        const run = await runAutomationNow({
            accountId: 'acct-run-now',
            automationId: 'auto-run-now',
        });

        expect(run).toMatchObject({ id: 'run-manual-1' });
        expect(state.publicationLocks).toBe(1);
    });

    it('deleteAutomationTx parallelizes the 3 independent child deletes', async () => {
        const now = new Date('2026-11-29T00:00:00.000Z');
        let inFlightDeletes = 0;
        let maxConcurrentDeletes = 0;
        const gates: Array<() => void> = [];

        const trackedDelete = () => new Promise<{ count: number }>((resolve) => {
            inFlightDeletes += 1;
            maxConcurrentDeletes = Math.max(maxConcurrentDeletes, inFlightDeletes);
            const done = () => {
                inFlightDeletes -= 1;
                resolve({ count: 1 });
            };
            gates.push(done);
            if (gates.length === 3) {
                for (const release of gates) release();
            } else {
                setTimeout(done, 20);
            }
        });

        const tx = {
            $queryRaw: vi.fn(async () => []),
            automation: {
                findFirst: vi.fn(async () => ({
                    id: 'auto-del-1',
                    accountId: 'acct-del-1',
                    enabled: true,
                    templateVersion: 1,
                    assignments: [],
                    triggers: [],
                })),
                updateMany: vi.fn(async () => ({ count: 1 })),
            },
            automationAssignment: { deleteMany: vi.fn(trackedDelete) },
            automationTrigger: { updateMany: vi.fn(trackedDelete) },
            automationEventSourceStatus: { deleteMany: vi.fn(trackedDelete) },
        } as unknown as Tx;

        const result = await deleteAutomationTx(tx, {
            accountId: 'acct-del-1',
            automationId: 'auto-del-1',
        });

        expect(result).toEqual({ removedRevision: 1 });
        expect(maxConcurrentDeletes).toBe(3);
    });
});

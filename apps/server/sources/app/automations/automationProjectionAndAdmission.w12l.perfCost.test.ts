import { afterEach, describe, expect, it, vi } from 'vitest';

const boundary = await vi.hoisted(async () => ({
    tx: {} as Record<string, unknown>,
}));

const transactions = await vi.hoisted(async () => {
    const { createDbTransactionMock, inTxPostgresControlStatementMock } = await import('@/app/api/testkit/dbMocks');
    return createDbTransactionMock(() => ({ ...inTxPostgresControlStatementMock, ...boundary.tx }));
});

vi.mock('@/storage/db', async (original) => ({
    ...await original<typeof import('@/storage/db')>(),
    db: transactions.wrapDb({}),
    getActivePrismaRuntime: () => ({ DbNull: null, JsonNull: null }),
}));

vi.mock('@/storage/prisma', async (original) => ({
    ...await original<typeof import('@/storage/prisma')>(),
    withSqliteReadSnapshot: transactions.readSnapshot,
    getActivePrismaRuntime: () => ({ DbNull: null, JsonNull: null }),
}));

const counters = vi.hoisted(() => ({
    workflowRecipeParses: 0,
    executionRecipeParses: 0,
    observationOnlyParses: 0,
    canonicalStringifies: 0,
    acquireFenceCalls: 0,
}));

vi.mock('@happier-dev/protocol/automations/automationWorkflowRecipeV2', async (original) => {
    const mod = await original<typeof import('@happier-dev/protocol/automations/automationWorkflowRecipeV2')>();
    return {
        ...mod,
        parseAutomationStoredWorkflowDefinitionRecipeV2: (...args: Parameters<typeof mod.parseAutomationStoredWorkflowDefinitionRecipeV2>) => {
            counters.workflowRecipeParses += 1;
            return mod.parseAutomationStoredWorkflowDefinitionRecipeV2(...args);
        },
        parseAutomationObservationOnlyDefinitionV1: (...args: Parameters<typeof mod.parseAutomationObservationOnlyDefinitionV1>) => {
            counters.observationOnlyParses += 1;
            return mod.parseAutomationObservationOnlyDefinitionV1(...args);
        },
    };
});

vi.mock('@happier-dev/protocol/automations/automationRunExecutionRecipeV1', async (original) => {
    const mod = await original<typeof import('@happier-dev/protocol/automations/automationRunExecutionRecipeV1')>();
    return {
        ...mod,
        parseAutomationStoredDefinitionExecutionRecipeV1: (...args: Parameters<typeof mod.parseAutomationStoredDefinitionExecutionRecipeV1>) => {
            counters.executionRecipeParses += 1;
            return mod.parseAutomationStoredDefinitionExecutionRecipeV1(...args);
        },
    };
});

vi.mock('@happier-dev/protocol/crypto/canonicalJson', async (original) => {
    const mod = await original<typeof import('@happier-dev/protocol/crypto/canonicalJson')>();
    return {
        ...mod,
        createCanonicalJsonSigningInput: (...args: Parameters<typeof mod.createCanonicalJsonSigningInput>) => {
            counters.canonicalStringifies += 1;
            return mod.createCanonicalJsonSigningInput(...args);
        },
    };
});

vi.mock('@/app/encryption/accountEncryptionTransition', async (original) => {
    const mod = await original<typeof import('@/app/encryption/accountEncryptionTransition')>();
    return {
        ...mod,
        acquireAccountEncryptionTransitionFenceInTx: async (..._args: Parameters<typeof mod.acquireAccountEncryptionTransitionFenceInTx>) => {
            counters.acquireFenceCalls += 1;
            return {
                status: 'ready' as const,
                account: {
                    id: 'acc-1',
                    currentness: { encryptionMode: 'plain' as const, publicKey: 'ab'.repeat(32), contentPublicKey: null, contentPublicKeySig: null },
                },
            };
        },
    };
});

import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { inTx } from '@/storage/inTx';
import { toAutomationDefinitionListItemApiDto } from './automationApiProjection';
import { admitAutomationRunsTx } from './automationRunAdmissionService';
import type { AutomationListItem } from './automationTypes';

afterEach(() => {
    counters.workflowRecipeParses = 0;
    counters.executionRecipeParses = 0;
    counters.observationOnlyParses = 0;
    counters.canonicalStringifies = 0;
    counters.acquireFenceCalls = 0;
});

function buildWorkflowTemplateCiphertext(): string {
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: 1,
        triggerEvidence: null,
        workflow: {
            t: 'plain',
            v: {
                workspace: { directory: '/repo' },
                executionTarget: { kind: 'session' },
                inlineDefinition: {
                    version: 1,
                    blocks: [{
                        kind: 'action',
                        id: 'notice',
                        actionId: 'notifications.notify_me',
                        input: { message: { kind: 'literal', value: 'Nightly check' } },
                    }],
                },
            },
        },
    });
    if (serialized.kind !== 'available') throw new Error('Expected valid workflow recipe');
    return serialized.serialized;
}

describe('W12-L Automations projection & batch admission cost contracts', () => {
    it('parses templateCiphertext at most once per workflow row in toAutomationDefinitionListItemApiDto without canonical re-serialization', () => {
        const now = new Date();
        const templateCiphertext = buildWorkflowTemplateCiphertext();
        counters.canonicalStringifies = 0;
        counters.workflowRecipeParses = 0;
        counters.executionRecipeParses = 0;
        counters.observationOnlyParses = 0;

        const item = {
            id: 'auto-1',
            accountId: 'acc-1',
            name: 'Nightly check',
            description: null,
            enabled: true,
            priority: null,
            maxConcurrentRuns: null,
            targetType: null,
            workflowDefinitionId: null,
            scopeSessionId: null,
            deploymentEnvironmentId: null,
            deploymentPreviewRole: null,
            managedTargetIndexed: false,
            managedTargetHomeId: null,
            managedTargetManagedId: null,
            templateVersion: 1,
            templateCiphertext,
            createdAt: now,
            updatedAt: now,
            assignments: [],
            triggers: [],
        } as unknown as AutomationListItem;

        const dto = toAutomationDefinitionListItemApiDto(
            item,
            null,
            new Map(),
            new Map(),
            { mode: 'plain', version: 1, contentKeyFingerprint: null },
        );

        expect(dto.id).toBe('auto-1');
        // Previously called workflow parse 2x, execution parse 1x, observationOnly parse 2x, plus an extra canonicalStringify + outer re-parse.
        expect(counters.workflowRecipeParses).toBe(1);
        expect(counters.executionRecipeParses).toBe(0);
        expect(counters.observationOnlyParses).toBe(0);
    });

    it('hoists homeEffectiveEnv, encryption fence, unlimited concurrent admission, and skips unmanaged wakes across a batch in admitAutomationRunsTx', async () => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'sqlite');
        vi.stubEnv('HAPPY_DB_PROVIDER', 'sqlite');
        const now = new Date();
        const accountId = 'acc-1';
        const templateCiphertext = buildWorkflowTemplateCiphertext();
        const batchSize = 10;

        const automations = Array.from({ length: batchSize }, (_, index) => ({
            id: `auto-${index}`,
            accountId,
            enabled: true,
            deletedAt: null,
            targetType: null,
            templateVersion: 1,
            templateCiphertext,
            scopeSessionId: null,
            workflowDefinitionId: null,
            cloudSiteId: null,
            cloudJobKind: null,
            cloudScheduledPostId: null,
            cloudTeamId: null,
            cloudMediaHandoffs: null,
            presetPlacement: null,
            assignments: [
                {
                    machineId: 'machine-1',
                    priority: 0,
                    machine: {
                        accountId,
                        installationId: 'install-1',
                        revokedAt: null,
                        replacedByMachineId: null,
                        active: true,
                        presenceTransitions: 1,
                        managedResource: null,
                    },
                },
            ],
        }));

        let homeSettingsReads = 0;
        let homeGovernancePolicyReads = 0;
        let automationRunFindUniqueReads = 0;
        let runSeq = 0;
        boundary.tx = {
            $queryRaw: async () => [],
            $queryRawUnsafe: async () => [],
            $executeRawUnsafe: async (query: string) => {
                if (query.includes('UPDATE') && query.includes('Account')) return 1;
                return batchSize;
            },
            homeSettings: {
                findUnique: async () => {
                    homeSettingsReads += 1;
                    return null;
                },
            },
            homeGovernancePolicy: {
                findUnique: async () => {
                    homeGovernancePolicyReads += 1;
                    return null;
                },
            },
            account: {
                findUnique: async () => ({ id: accountId, status: 'active', seq: 1 }),
                findMany: async () => [{ id: accountId, status: 'active', seq: ++runSeq }],
                update: async () => ({ seq: ++runSeq }),
            },
            accountChange: {
                findMany: async () => [],
                upsert: async () => ({ cursor: runSeq }),
                deleteMany: async () => ({ count: 0 }),
                createMany: async () => ({ count: batchSize }),
            },
            machine: {
                findMany: async () => [{
                    id: 'machine-1',
                    accountId,
                    installationId: 'install-1',
                    revokedAt: null,
                    replacedByMachineId: null,
                    active: true,
                    dataEncryptionKey: null,
                    metadata: '{}',
                    daemonState: null,
                    managedResource: null,
                    account: { status: 'active', encryptionMode: 'plain' },
                }],
            },
            teamMembership: { findMany: async () => [] },
            machineShare: { findMany: async () => [] },
            machineGrant: { findMany: async () => [] },
            automation: {
                findMany: async () => automations,
            },
            automationTrigger: {
                findMany: async () => [],
            },
            automationRun: {
                findUnique: async () => {
                    automationRunFindUniqueReads += 1;
                    return null;
                },
                findMany: async () => [],
                create: async (args: { data: Record<string, unknown> }) => {
                    const id = `run-admitted-${++runSeq}`;
                    return {
                        id,
                        automationId: args.data.automationId,
                        accountId,
                        originKind: 'automation',
                        originSessionId: null,
                        triggerId: null,
                        causeKind: 'manual',
                        causeTriggerKind: null,
                        causeOccurredAt: now,
                        causeSourceSessionId: null,
                        causeSourceTurnId: null,
                        causeOccurrenceKey: null,
                        causeConversationKey: null,
                        causeConversationKind: null,
                        causeConversationMessageId: null,
                        causeConversationThreadId: null,
                        causeConversationAccountId: null,
                        causeConversationAuthorAccountId: null,
                        causeConversationSessionId: null,
                        causeConversationParticipantId: null,
                        causeConversationRoundId: null,
                        state: 'queued',
                        revision: 1,
                        attempt: 0,
                        scheduledAt: now,
                        dueAt: now,
                        claimedAt: null,
                        startedAt: null,
                        finishedAt: null,
                        createdAt: now,
                        updatedAt: now,
                        claimedByMachineId: null,
                        leaseExpiresAt: null,
                        summaryCiphertext: null,
                        errorCode: null,
                        errorMessage: null,
                        resultEnvelope: null,
                        resultEnvelopeBytes: null,
                        executionDispatchState: null,
                        executionAttempt: null,
                        replyHandoffId: null,
                        replyHandoffState: null,
                        replyHandoffAttempt: 0,
                        replyHandoffDueAt: null,
                        workflowCustodyState: 'pending',
                        producedSessionId: null,
                    };
                },
            },
            session: {
                findMany: async () => [],
            },
            sessionFollowEdge: {
                findMany: async () => [],
            },
        };

        const results = await inTx(async (tx) => await admitAutomationRunsTx({
            tx,
            accountId,
            knownAbsentOccurrences: true,
            recipeFeaturePolicy: { workflowsEnabled: true },
            admissions: automations.map((automation, index) => ({
                automationId: automation.id,
                cause: { kind: 'manual' as const, invokedAt: now.getTime() },
                manualIdempotencyKey: `key-${index}`,
                now,
            })),
        }));

        expect(results, JSON.stringify(results)).toHaveLength(batchSize);
        expect(results.every((result) => result.kind === 'admitted'), JSON.stringify(results[0])).toBe(true);
        const diag = JSON.stringify({
            counters,
            homeSettingsReads,
            homeGovernancePolicyReads,
            automationRunFindUniqueReads,
        });
        // Real unmocked readHomeEffectiveEnv + admitAutomationConcurrentRunInTx + encryption fence hoisted ONCE for the 10-run batch (was 10x each)!
        expect(homeSettingsReads, diag).toBe(1);
        expect(homeGovernancePolicyReads, diag).toBe(1);
        expect(counters.acquireFenceCalls, diag).toBe(1);
        // No assigned machine has managedResource !== null -> 0 redundant publishManagedRunWakeInTx automationRun.findUnique reads (was 10)!
        expect(automationRunFindUniqueReads, diag).toBe(0);
    });
});

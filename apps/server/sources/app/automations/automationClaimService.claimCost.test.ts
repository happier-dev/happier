import { afterEach, expect, it, vi } from 'vitest';

const boundary = await vi.hoisted(async () => ({
    tx: {} as Record<string, unknown>,
    recipeParseCount: 0,
    causeDecodeCount: 0,
}));

const transactions = await vi.hoisted(async () => {
    const { createDbTransactionMock, inTxPostgresControlStatementMock } = await import('@/app/api/testkit/dbMocks');
    return createDbTransactionMock(() => ({ ...inTxPostgresControlStatementMock, ...boundary.tx }));
});

vi.mock('@/storage/db', async original => ({
    ...await original<typeof import('@/storage/db')>(),
    db: transactions.wrapDb({}),
}));

vi.mock('@/storage/prisma', async original => ({
    ...await original<typeof import('@/storage/prisma')>(),
    withSqliteReadSnapshot: transactions.readSnapshot,
}));

vi.mock('@happier-dev/protocol/automations/automationRunExecutionRecipeV1', async original => {
    const mod = await original<typeof import('@happier-dev/protocol/automations/automationRunExecutionRecipeV1')>();
    return {
        ...mod,
        parseAutomationRunExecutionRecipeV1: (...args: Parameters<typeof mod.parseAutomationRunExecutionRecipeV1>) => {
            boundary.recipeParseCount += 1;
            return mod.parseAutomationRunExecutionRecipeV1(...args);
        },
    };
});

vi.mock('./automationRunCauseCodec', async original => {
    const mod = await original<typeof import('./automationRunCauseCodec')>();
    return {
        ...mod,
        decodeAutomationRunCause: (...args: Parameters<typeof mod.decodeAutomationRunCause>) => {
            boundary.causeDecodeCount += 1;
            return mod.decodeAutomationRunCause(...args);
        },
    };
});

import { serializeAutomationRunExecutionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { claimAutomationRun, toAutomationV3WorkerClaimResponse } from './automationClaimService';

afterEach(() => {
    vi.unstubAllEnvs();
    boundary.recipeParseCount = 0;
    boundary.causeDecodeCount = 0;
});

it('W5-BE-03/R2-BE-5: parses executionInputEnvelope 1x, reads Machine 1x, runs eligibility CTE 1x, builds V3 claim DTO 1x, and parallelizes trigger + checkpoint reads', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');

    const accountId = 'owner-1';
    const machineId = 'machine-1';
    const machineInstallationId = 'install-1';
    const automationId = 'auto-1';
    const triggerId = 'trigger-1';
    const runId = 'run-1';
    const scopeSessionId = 'session-1';
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + 30_000);

    const serializedRecipe = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        template: { t: 'plain', v: { v: 1, prompt: 'Run check' } },
        triggerEvidence: null,
        target: {
            kind: 'newSession',
            spawn: {
                executionTarget: { serverId: 'server-1', machineId },
                directory: { kind: 'path', path: '/repo' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            },
        },
        assignmentMachineIds: [machineId],
    });
    if (serializedRecipe.kind !== 'available') throw new Error('Expected valid recipe');
    const executionInputEnvelope = serializedRecipe.serialized;

    const counts = {
        machineReads: 0,
        eligibilityCteQueries: 0,
        triggerReads: 0,
        checkpointReads: 0,
        triggerAndCheckpointInParallel: false,
    };

    let triggerReadStarted = false;
    let releaseTriggerRead: (() => void) | null = null;
    const triggerBarrier = new Promise<void>(resolve => {
        releaseTriggerRead = resolve;
    });

    const candidateRow = {
        id: runId,
        accountId,
        automationId,
        originKind: 'automation',
        originSessionId: null,
        triggerId,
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
        workflowAcceptedSnapshotEnvelope: null,
        workflowResumeRequestedRevision: null,
        state: 'queued',
        revision: 1,
        attempt: 0,
        executionDispatchState: null,
        executionAttempt: null,
        executionInputEnvelope,
        workflowCustodyState: null,
        automation: { scopeSessionId },
        leaseExpiresAt: null,
        dueAt: now,
        assignments: [{ machineId, admittedMachineInstallationId: machineInstallationId, admittedMachineRole: 'owner' }],
    };

    const claimedRow = {
        ...candidateRow,
        state: 'claimed',
        revision: 2,
        attempt: 1,
        claimedByMachineId: machineId,
        claimedAt: now,
        leaseExpiresAt,
        startedAt: null,
        finishedAt: null,
        scheduledAt: now,
        createdAt: now,
        updatedAt: now,
        summaryCiphertext: null,
        errorCode: null,
        errorMessage: null,
        resultEnvelope: null,
        resultEnvelopeBytes: null,
        triggerEvidenceEnvelope: null,
        replyHandoffId: null,
        replyHandoffState: null,
        automation: {
            id: automationId,
            name: 'Test automation',
            enabled: true,
            workflowDefinitionId: null,
            scopeSessionId,
        },
    };

    let automationRunFindManyCalls = 0;

    boundary.tx = {
        $queryRaw: async (query: unknown) => {
            const sql = Array.isArray(query)
                ? query.join('?')
                : typeof query === 'object' && query !== null
                    ? ('sql' in query
                        ? String((query as { sql: unknown }).sql)
                        : 'strings' in query && Array.isArray((query as { strings: unknown }).strings)
                            ? (query as { strings: string[] }).strings.join('?')
                            : '')
                    : '';
            if (sql.trim() === 'SHOW statement_timeout') {
                return [{ statement_timeout: '0' }];
            }
            if (sql.includes('claim_exclusions')) {
                counts.eligibilityCteQueries += 1;
                return [];
            }
            if (sql.includes('UPDATE "Account"')) return [{ accountId, seq: 2, cursor: 2 }];
            return [];
        },
        $queryRawUnsafe: async (query: string) => {
            if (query.includes('UPDATE "Account"') || query.includes('AccountChange')) return [{ accountId, seq: 2, cursor: 2 }];
            return [{ id: accountId }];
        },
        account: {
            findUnique: async () => ({
                id: accountId,
                seq: 1,
                publicKey: 'ab'.repeat(32),
                encryptionMode: 'plain',
                contentPublicKey: null,
                contentPublicKeySig: null,
            }),
            update: async () => ({ seq: 2 }),
        },
        accountChange: {
            upsert: async () => ({ cursor: 2 }),
        },
        machine: {
            findFirst: async () => {
                counts.machineReads += 1;
                return {
                    id: machineId,
                    accountId,
                    installationId: machineInstallationId,
                    account: { encryptionMode: 'plain' },
                };
            },
        },
        session: {
            findFirst: async () => ({ id: scopeSessionId }),
        },
        automationTrigger: {
            findMany: async () => [],
            updateMany: async () => ({ count: 0 }),
            findFirst: async (args: { where?: { deletedAt?: null } }) => {
                if (args?.where && 'deletedAt' in args.where) {
                    counts.triggerReads += 1;
                    triggerReadStarted = true;
                    await Promise.race([
                        triggerBarrier,
                        new Promise<void>(resolve => setTimeout(resolve, 100)),
                    ]);
                    return { id: triggerId };
                }
                return null;
            },
        },
        automationRun: {
            findMany: async (args: { select?: Record<string, unknown> }) => {
                automationRunFindManyCalls += 1;
                // Publication audience lookup vs discovery vs full candidate read
                if (args?.select && 'causeKind' in args.select && !('executionInputEnvelope' in args.select)) {
                    return [candidateRow];
                }
                if (args?.select && 'executionInputEnvelope' in args.select) {
                    return [candidateRow];
                }
                return [];
            },
            findFirst: async (args: { where?: { state?: unknown } }) => {
                if (args?.where?.state === 'succeeded') {
                    counts.checkpointReads += 1;
                    if (triggerReadStarted) {
                        counts.triggerAndCheckpointInParallel = true;
                        releaseTriggerRead?.();
                    }
                    return null;
                }
                return null;
            },
            findUnique: async () => claimedRow,
            updateMany: async () => ({ count: 1 }),
        },
        automationWorkerClaimReceipt: {
            findUnique: async () => null,
            create: async () => ({ id: 'receipt-1' }),
        },
        sessionFollowEdge: { findMany: async () => [] },
        managedMachine: { findMany: async () => [] },
    };

    const result = await claimAutomationRun({
        accountId,
        machineId,
        leaseDurationMs: 30_000,
        recipeFeaturePolicy: { workflowsEnabled: true },
        claimRequest: {
            machineInstallationId,
            nonce: 'nonce-1',
            expiresAt: new Date(now.getTime() + 60_000),
        },
    });

    const causeDecodesAfterClaim = boundary.causeDecodeCount;
    const response = toAutomationV3WorkerClaimResponse(result, accountId);

    expect(response.run?.id).toBe(runId);
    expect(counts.machineReads).toBe(1);
    expect(counts.eligibilityCteQueries).toBe(1);
    expect(boundary.recipeParseCount).toBe(1);
    expect(counts.triggerReads).toBe(1);
    expect(counts.checkpointReads).toBe(1);
    expect(counts.triggerAndCheckpointInParallel).toBe(true);
    // toAutomationV3WorkerClaimResponse reuses the DTO already built in createClaimReceiptTx
    expect(boundary.causeDecodeCount).toBe(causeDecodesAfterClaim);
    expect(automationRunFindManyCalls).toBeGreaterThan(0);
});

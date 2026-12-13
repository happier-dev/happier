import { afterEach, expect, it, vi } from 'vitest';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';

const boundary = await vi.hoisted(async () => {
    const { createDbMaintenanceClient } = await import('@/storage/prisma');
    const client = await createDbMaintenanceClient('postgres', 'postgresql://fields:fields@127.0.0.1:1/fields');
    return {
        tx: {} as Record<string, unknown>,
        fields: client.automationRun.fields,
        publicationLockCalls: 0,
        measureEnvelopeCalls: 0,
    };
});

const transactions = await vi.hoisted(async () => {
    const { createDbTransactionMock, inTxPostgresControlStatementMock } = await import('@/app/api/testkit/dbMocks');
    return createDbTransactionMock(() => ({ ...inTxPostgresControlStatementMock, ...boundary.tx }));
});

vi.mock('@/storage/db', async original => ({
    ...await original<typeof import('@/storage/db')>(),
    db: transactions.wrapDb({ automationRun: { fields: boundary.fields } }),
}));

vi.mock('@/storage/prisma', async original => ({
    ...await original<typeof import('@/storage/prisma')>(),
    withSqliteReadSnapshot: transactions.readSnapshot,
}));

vi.mock('./acquireWorkflowPublicationLocksInTx', async original => {
    const mod = await original<typeof import('./acquireWorkflowPublicationLocksInTx')>();
    return {
        ...mod,
        acquireWorkflowPublicationLocksInTx: async (...args: Parameters<typeof mod.acquireWorkflowPublicationLocksInTx>) => {
            boundary.publicationLockCalls += 1;
            return await mod.acquireWorkflowPublicationLocksInTx(...args);
        },
    };
});

vi.mock('@happier-dev/protocol/actions/externalActionLimits', async original => {
    const mod = await original<typeof import('@happier-dev/protocol/actions/externalActionLimits')>();
    return {
        ...mod,
        measureExternalActionResultResponseEnvelopeUtf8BytesV1: (...args: Parameters<typeof mod.measureExternalActionResultResponseEnvelopeUtf8BytesV1>) => {
            boundary.measureEnvelopeCalls += 1;
            return mod.measureExternalActionResultResponseEnvelopeUtf8BytesV1(...args);
        },
    };
});

import {
    admitWorkflowRun,
    listWorkflowRuns,
    listWorkflowRunsForRecovery,
    summarizeWorkflowRuns,
} from './workflowRunService';

afterEach(() => {
    vi.unstubAllEnvs();
    boundary.publicationLockCalls = 0;
    boundary.measureEnvelopeCalls = 0;
});

it('R2-BE-7a: admitWorkflowRun acquires publication locks 1x and avoids redundant AutomationRun re-read in markWorkflowRunChangedTx', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', `srv_${'a'.repeat(32)}`);

    const accountId = 'owner-1';
    const machineId = 'machine-1';
    const runId = '11111111-1111-4111-8111-111111111111';
    const now = new Date();
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        acceptedSnapshot: await materializeWorkflowAcceptedSnapshotFixture({
            definition: {
                version: 1,
                inputs: [],
                defaults: {},
                blocks: [{ kind: 'wait', id: 'answer', document: { text: 'Wait', references: [], attachments: [] }, result: { kind: 'text' } }],
            },
            context: {
                source: { kind: 'inline' },
                inputs: {},
                machineId,
                executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct' },
                authorization: { principal: { kind: 'host' } },
            },
        }),
    }));

    const createdRow = {
        id: runId,
        accountId,
        managedCreationId: null,
        sourceArtifactId: null,
        visibleTeamId: null,
        originKind: 'direct',
        automationId: null,
        originSessionId: null,
        originDiscussionId: null,
        producedSessionId: null,
        triggerId: null,
        causeKind: null,
        causeTriggerKind: null,
        causeOccurredAt: null,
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
        revision: 0,
        attempt: 0,
        claimedByMachineId: null,
        leaseExpiresAt: null,
        workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
        workflowDisplaySummaryEnvelope: null,
        workflowCheckpointEnvelope: null,
        workflowCheckpointEnvelopeBytes: null,
        workflowCustodyState: 'pending',
        workflowResumeRequestedRevision: null,
        originDeliveryAckRevision: null,
        executionInputEnvelope: null,
        resultEnvelope: null,
        resultEnvelopeBytes: null,
        errorCode: null,
        errorMessage: null,
        scheduledAt: now,
        dueAt: now,
        startedAt: null,
        finishedAt: null,
        createdAt: now,
        updatedAt: now,
        assignments: [{ machineId, admittedMachineInstallationId: 'install-1', admittedMachineRole: 'owner' }],
        readStates: [],
        workflowInvocations: [],
        _count: { workflowInvocations: 0 },
    };

    let mutationRowFindUniqueCalls = 0;
    let invocationAttentionQueries = 0;
    boundary.tx = {
        $queryRawUnsafe: async (query: string) => {
            if (query.includes('RETURNING "accountId", "cursor"')) {
                return [{ accountId, cursor: 2, entityId: `workflow-run:${runId}`, hint: null, artifactKind: null }];
            }
            if (query.includes('FROM "ManagedMachine"')) return [];
            if (query.includes('FROM "Machine"')) return [{ accountId }];
            return [{ id: accountId, accountId, seq: 2, cursor: 2, entityId: `workflow-run:${runId}`, hint: null, artifactKind: null }];
        },
        account: {
            findUnique: async () => ({
                id: accountId,
                seq: 1,
                publicKey: 'ab'.repeat(32),
                encryptionMode: 'plain',
                contentPublicKey: null,
                contentPublicKeySig: null,
                settings: null,
                settingsVersion: 0,
            }),
            update: async () => ({ seq: 2 }),
        },
        accountChange: {
            upsert: async () => ({ cursor: 2 }),
        },
        machine: {
            findUnique: async () => ({
                id: machineId,
                accountId,
                kind: 'regular',
                active: true,
                installationId: 'install-1',
                revokedAt: null,
                replacedByMachineId: null,
                metadata: null,
                metadataBytes: null,
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: null,
                managedResource: null,
                account: { encryptionMode: 'plain', status: 'active' },
                grants: [],
            }),
            findMany: async () => [{ accountId }],
        },
        automationRun: {
            findUnique: async (args?: { select?: Record<string, unknown> }) => {
                // markWorkflowRunChangedTx's fallback select has originDeliveryAckRevision + managedCreationId without assignments
                if (args?.select && 'originDeliveryAckRevision' in args.select && !('assignments' in args.select)) {
                    mutationRowFindUniqueCalls += 1;
                }
                return null;
            },
            findMany: async () => [],
            create: async () => createdRow,
        },
        automationTrigger: { findMany: async () => [] },
        sessionFollowEdge: { findMany: async () => [] },
        session: { findMany: async () => [] },
        managedMachine: { findFirst: async () => null, findMany: async () => [] },
        workflowRunInvocation: {
            findMany: async () => [],
            groupBy: async () => {
                invocationAttentionQueries += 1;
                return [];
            },
        },
    };

    const result = await admitWorkflowRun({
        accountId,
        runId,
        origin: { kind: 'direct' },
        machineId,
        acceptedEnvelope,
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });

    expect(result.kind).toBe('created');
    expect(boundary.publicationLockCalls).toBe(1);
    // 0 post-create AutomationRun re-reads in markWorkflowRunChangedTx and 0 attention scans on a brand-new queued run
    expect(mutationRowFindUniqueCalls).toBe(0);
    expect(invocationAttentionQueries).toBe(0);
});

it('R2-BE-7b: listWorkflowRuns executes progress, selected invocations, frontier continuations, and page keys serially in tx', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');

    const accountId = 'owner-1';
    const runId = '11111111-1111-4111-8111-111111111111';
    const now = new Date();
    const row = {
        id: runId,
        accountId,
        managedCreationId: null,
        sourceArtifactId: null,
        visibleTeamId: null,
        originKind: 'direct',
        automationId: null,
        originSessionId: null,
        originDiscussionId: null,
        producedSessionId: null,
        triggerId: null,
        causeKind: null,
        causeTriggerKind: null,
        causeOccurredAt: null,
        state: 'running',
        revision: 1,
        attempt: 1,
        claimedByMachineId: 'machine-1',
        leaseExpiresAt: null,
        workflowDisplaySummaryEnvelope: null,
        workflowCustodyState: 'pending',
        workflowResumeRequestedRevision: null,
        originDeliveryAckRevision: null,
        errorCode: null,
        errorMessage: null,
        dueAt: now,
        finishedAt: null,
        createdAt: now,
        updatedAt: now,
        assignments: [{ machineId: 'machine-1' }],
        readStates: [],
        workflowInvocations: [],
        account: {
            id: accountId,
            publicKey: 'ab'.repeat(32),
            encryptionMode: 'plain',
            contentPublicKey: null,
            contentPublicKeySig: null,
        },
        _count: { workflowInvocations: 1 },
    };

    let inFlight = 0;
    let maxConcurrent = 0;
    let progressPending = false;
    let keysStartedWhileProgressPending = false;
    const track = async <T>(fn: () => Promise<T>): Promise<T> => {
        inFlight += 1;
        if (inFlight > maxConcurrent) maxConcurrent = inFlight;
        try { return await fn(); } finally { inFlight -= 1; }
    };

    boundary.tx = {
        account: {
            findMany: () => track(async () => [{
                id: accountId,
                seq: 1,
                publicKey: 'ab'.repeat(32),
                encryptionMode: 'plain',
                contentPublicKey: null,
                contentPublicKeySig: null,
            }]),
        },
        teamMembership: { findMany: () => track(async () => []) },
        artifactGrant: { findMany: () => track(async () => []) },
        simpleCache: { findUnique: () => track(async () => null) },
        automationRun: {
            groupBy: () => track(async () => []),
            findMany: (args: { select?: Record<string, unknown> }) => track(async () => {
                if (args?.select && Object.keys(args.select).length === 2 && 'workflowAcceptedSnapshotEnvelope' in args.select) {
                    return [{ id: runId, workflowAcceptedSnapshotEnvelope: '{}' }];
                }
                return [{ ...row, workflowAcceptedSnapshotEnvelope: '{}' }];
            }),
        },
        workflowRunInvocation: {
            groupBy: () => track(async () => {
                progressPending = true;
                try {
                    await new Promise<void>(resolve => setTimeout(resolve, 20));
                    return [];
                } finally {
                    progressPending = false;
                }
            }),
            findMany: () => track(async () => []),
        },
        workflowRunDataKeyEnvelope: {
            findMany: () => track(async () => {
                if (progressPending) {
                    keysStartedWhileProgressPending = true;
                }
                return [];
            }),
        },
    };

    const result = await listWorkflowRuns({
        accountId,
        pageByteLimit: 64_000,
        limit: 10,
    });

    expect(result.runs).toHaveLength(1);
    expect(keysStartedWhileProgressPending).toBe(false);
    expect(maxConcurrent).toBe(1);
});

it('R2-BE-7c: summarizeCombinedWorkflowRuns uses O(n) incremental byte accounting instead of O(n^2) envelope re-serialization', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');

    const accountId = 'owner-1';
    const sourceArtifactIds = Array.from({ length: 40 }, (_, i) => `art-${i}`);
    const automationIds = Array.from({ length: 40 }, (_, i) => `auto-${i}`);

    boundary.tx = {
        $queryRaw: async () => [],
        teamMembership: { findMany: async () => [] },
        artifactGrant: { findMany: async () => [] },
    };

    const result = await summarizeWorkflowRuns({
        accountId,
        sourceArtifactIds,
        automationIds,
        recent: 3,
        pageByteLimit: 100_000,
    });

    expect(result.summaries).toHaveLength(40);
    expect(result.automationSummaries).toHaveLength(40);
    expect(result.remainingSourceArtifactIds).toEqual([]);
    expect(result.remainingAutomationIds).toEqual([]);
    // O(1) envelope measurements (empty baseline + final page check) instead of 81 O(n^2) measurements
    expect(boundary.measureEnvelopeCalls).toBeLessThanOrEqual(2);
});

it('R2-BE-7d: listWorkflowRunsForRecovery does not acquire Account write-fence lock ($queryRawUnsafe FOR NO KEY UPDATE)', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');

    let writeFenceLockCalls = 0;
    boundary.tx = {
        $queryRawUnsafe: async () => {
            writeFenceLockCalls += 1;
            return [{ id: 'owner-1' }];
        },
        account: {
            findUnique: async () => ({
                id: 'owner-1',
                publicKey: 'ab'.repeat(32),
                encryptionMode: 'plain',
                contentPublicKey: null,
                contentPublicKeySig: null,
            }),
        },
        automationRun: { findMany: async () => [] },
        workflowRunInvocation: { findMany: async () => [] },
    };

    const result = await listWorkflowRunsForRecovery({
        accountId: 'owner-1',
        machineId: 'machine-1',
        pageByteLimit: 4096,
    });

    expect(result.candidates).toEqual([]);
    expect(writeFenceLockCalls).toBe(0);
});

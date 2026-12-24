import { afterEach, expect, it, vi } from 'vitest';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';

const boundary = await vi.hoisted(async () => {
    const { createDbMaintenanceClient } = await import('@/storage/prisma');
    // Prisma field references do not open a connection; the unreachable URL is never used.
    const client = await createDbMaintenanceClient('postgres', 'postgresql://fields:fields@127.0.0.1:1/fields');
    return { tx: {}, fields: client.automationRun.fields };
});
const transactions = await vi.hoisted(async () => {
    const { createDbTransactionMock, inTxPostgresControlStatementMock } = await import('@/app/api/testkit/dbMocks');
    return createDbTransactionMock(() => ({ ...inTxPostgresControlStatementMock, ...boundary.tx }));
});
// The only substitute is the database transport; transaction lifecycle, locking,
// currentness, envelopes and terminal publication execute their real owners.
vi.mock('@/storage/db', async original => ({
    ...await original<typeof import('@/storage/db')>(),
    db: transactions.wrapDb({ automationRun: { fields: boundary.fields } }),
}));
vi.mock('@/storage/prisma', async original => ({
    ...await original<typeof import('@/storage/prisma')>(), withSqliteReadSnapshot: transactions.readSnapshot,
}));
import { commitWorkflowInvocationFact } from './workflowRunService';

afterEach(() => vi.unstubAllEnvs());

it('commits an idempotent invocation fact with constant query cost across assigned targets', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', `srv_${'a'.repeat(32)}`);
    const accountId = 'owner';
    const runId = '11111111-1111-4111-8111-111111111111';
    const invocationId = '22222222-2222-4222-8222-222222222222';
    const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: invocationId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
            blockKind: 'root', attempt: '0', logicalInvocationRecordId: invocationId },
    }));
    const counts: number[] = [];
    for (const size of [1, 100]) {
        let queries = 0;
        const read = <T>(value: T) => async () => { queries++; return value; };
        const now = new Date();
        const run = { id: runId, accountId, originKind: 'direct', automationId: null, causeKind: null,
            sourceArtifactId: null, visibleTeamId: null, originSessionId: null, producedSessionId: null,
            executionInputEnvelope: null, account: { encryptionMode: 'plain' }, workflowCustodyState: 'pending',
            state: 'running', revision: 1, attempt: 0, claimedByMachineId: 'm0', originDeliveryAckRevision: null,
            assignments: Array.from({ length: size }, (_, i) => ({ machineId: `m${i}` })) };
        const invocation = { id: invocationId, runId, sequence: 0n, parentRecordId: null, memberOrdinal: 0n,
            attempt: 0n, contentRevision: 0n, lifecycle: 'running', contentEnvelope: envelope, createdAt: now, updatedAt: now };
        boundary.tx = {
            $queryRawUnsafe: async (query: string) => {
                queries++;
                if (query.includes('FROM "ManagedMachine"')) return [];
                if (query.includes('FROM "Machine"')) return [{ accountId }];
                return [{ id: accountId }];
            },
            account: { findUnique: read({ id: accountId, seq: 1, publicKey: 'ab'.repeat(32), encryptionMode: 'plain',
                contentPublicKey: null, contentPublicKeySig: null, settings: null, settingsVersion: 0 }) },
            automationRun: { findMany: read([run]), findFirst: read(run), findUniqueOrThrow: read(run) },
            automationTrigger: { findMany: read([]) },
            sessionFollowEdge: { findMany: read([]) },
            session: { findMany: read([]) },
            machine: { findMany: read([{ accountId }]) },
            managedMachine: { findFirst: read(null), findMany: read([]) },
            workflowRunInvocation: { findFirst: async ({ where }: { where: { attempt?: unknown } }) => {
                queries++;
                return typeof where.attempt === 'object' ? null : invocation;
            } },
        };
        const result = await commitWorkflowInvocationFact({ accountId, runId, machineId: 'm0', parentAttempt: 0,
            invocationId, invocationAttempt: 0n, expectedContentRevision: 0n, expectedLifecycle: 'running',
            lifecycle: 'running', contentEnvelope: envelope,
            accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
        expect(result.parentRevision).toBe(1);
        counts.push(queries);
    }
    console.info('INVOCATION_FACT_COMMIT_QUERIES', counts);
    expect(counts[1]).toBe(counts[0]);
    expect(counts[0]).toBeLessThanOrEqual(11);
});

it('commits a non-attention step invocation fact without redundant AutomationRun reads, attention scans, lifecycle trigger scans, or post-write re-reads', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', `srv_${'a'.repeat(32)}`);
    const accountId = 'owner';
    const runId = '11111111-1111-4111-8111-111111111111';
    const parentRecordId = '33333333-3333-4333-8333-333333333333';
    const invocationId = '22222222-2222-4222-8222-222222222222';
    const makeEnvelope = (attempt: string, blockId: string) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: invocationId, sequence: '1', parentRecordId, memberOrdinal: '0', attempt },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: [] },
            blockKind: 'step', attempt, logicalInvocationRecordId: invocationId },
    }));
    const prevEnvelope = makeEnvelope('0', 'step-running');
    const nextEnvelope = makeEnvelope('0', 'step-completed');
    const now = new Date();
    const run = {
        id: runId, accountId, originKind: 'direct', automationId: null, causeKind: null,
        sourceArtifactId: null, visibleTeamId: null, originSessionId: null, producedSessionId: null,
        managedCreationId: null, finishedAt: null, attentionSeenFailureAt: null,
        account: { encryptionMode: 'plain' }, workflowCustodyState: 'pending',
        state: 'running', revision: 4, attempt: 0, claimedByMachineId: 'm0', originDeliveryAckRevision: null,
        assignments: [{ machineId: 'm0' }],
    };
    const invocation = {
        id: invocationId, runId, sequence: 1n, parentRecordId, memberOrdinal: 0n,
        attempt: 0n, contentRevision: 1n, lifecycle: 'running', contentEnvelope: prevEnvelope, createdAt: now, updatedAt: now,
    };

    const counts = {
        automationRunReads: 0,
        attentionScans: 0,
        invocationFindFirst: 0,
        invocationReRead: 0,
        triggerScans: 0,
        total: 0,
    };
    const publishedChanges: Array<{ kind: string; entityId: string; accountIds: string[] }> = [];
    boundary.tx = {
        $queryRawUnsafe: async (query: string) => {
            counts.total++;
            if (query.includes('FROM "ManagedMachine"')) return [];
            if (query.includes('UPDATE "Account"')) return [{ accountId, cursor: 2 }];
            if (query.includes('FROM "Account"')) return [{ id: accountId, seq: 2 }];
            return [{ id: runId }];
        },
        $executeRawUnsafe: async () => { counts.total++; return 1; },
        account: {
            findUnique: async () => {
                counts.total++;
                return { id: accountId, seq: 1, publicKey: 'ab'.repeat(32), encryptionMode: 'plain',
                    contentPublicKey: null, contentPublicKeySig: null, settings: null, settingsVersion: 0 };
            },
            update: async () => { counts.total++; return { seq: 2 }; },
        },
        accountChange: {
            upsert: async ({ create }: { create?: { accountId: string; kind: string; entityId: string } }) => {
                counts.total++;
                if (create) publishedChanges.push({ kind: create.kind, entityId: create.entityId, accountIds: [create.accountId] });
                return {};
            },
        },
        automationRun: {
            findMany: async () => { counts.total++; counts.automationRunReads++; return [run]; },
            findFirst: async () => { counts.total++; counts.automationRunReads++; return run; },
            findUnique: async () => { counts.total++; counts.automationRunReads++; return run; },
            findUniqueOrThrow: async () => { counts.total++; counts.automationRunReads++; return run; },
        },
        automationTrigger: {
            findMany: async () => { counts.total++; counts.triggerScans++; return []; },
        },
        sessionFollowEdge: { findMany: async () => { counts.total++; return []; } },
        managedMachine: { findFirst: async () => { counts.total++; return null; }, findMany: async () => { counts.total++; return []; } },
        workflowRunInvocation: {
            findFirst: async ({ where }: { where: { attempt?: unknown; lifecycle?: { in?: unknown } } }) => {
                counts.total++;
                counts.invocationFindFirst++;
                if (where.lifecycle && typeof where.lifecycle === 'object' && 'in' in where.lifecycle) {
                    counts.attentionScans++;
                    return null;
                }
                return typeof where.attempt === 'object' ? null : invocation;
            },
            updateMany: async () => { counts.total++; return { count: 1 }; },
            findUniqueOrThrow: async () => { counts.total++; counts.invocationReRead++; return { ...invocation, lifecycle: 'completed', contentRevision: 2n, contentEnvelope: nextEnvelope }; },
        },
    };

    const result = await commitWorkflowInvocationFact({
        accountId, runId, machineId: 'm0', parentAttempt: 0,
        invocationId, invocationAttempt: 0n, expectedContentRevision: 1n,
        expectedLifecycle: 'running', lifecycle: 'completed', contentEnvelope: nextEnvelope,
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });
    console.info('W2_02_STEP_COMMIT_COUNTS', counts);
    expect(result.lifecycle).toBe('completed');
    expect(result.contentRevision).toBe('2');
    expect(result.parentRevision).toBe(4);
    expect(counts.automationRunReads).toBeLessThanOrEqual(2);
    expect(counts.attentionScans).toBe(0);
    expect(counts.invocationReRead).toBe(0);
    expect(counts.triggerScans).toBe(0);
});

it('preserves attention revision bump, lifecycle trigger admission, and origin delivery hint on needs_attention transition', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', `srv_${'a'.repeat(32)}`);
    const accountId = 'owner';
    const runId = '11111111-1111-4111-8111-111111111111';
    const parentRecordId = '33333333-3333-4333-8333-333333333333';
    const invocationId = '22222222-2222-4222-8222-222222222222';
    const originSessionId = 'session-origin-1';
    const makeEnvelope = (blockId: string) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: invocationId, sequence: '1', parentRecordId, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: [] },
            blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocationId },
    }));
    const prevEnvelope = makeEnvelope('step-running');
    const nextEnvelope = makeEnvelope('step-attention');
    const now = new Date();
    const run = {
        id: runId, accountId, originKind: 'direct', automationId: null, causeKind: null,
        sourceArtifactId: null, visibleTeamId: null, originSessionId, producedSessionId: null,
        managedCreationId: null, finishedAt: null, attentionSeenFailureAt: null,
        account: { encryptionMode: 'plain' }, workflowCustodyState: 'pending',
        state: 'running', revision: 4, attempt: 0, claimedByMachineId: 'm0', originDeliveryAckRevision: 3,
        assignments: [{ machineId: 'm0' }],
    };
    const invocation = {
        id: invocationId, runId, sequence: 1n, parentRecordId, memberOrdinal: 0n,
        attempt: 0n, contentRevision: 1n, lifecycle: 'running', contentEnvelope: prevEnvelope, createdAt: now, updatedAt: now,
    };

    let revisionBumped = false;
    let lifecycleTriggerChecks = 0;
    let sessionDeliveryHintPublished = false;
    boundary.tx = {
        $queryRawUnsafe: async (query: string, ...args: unknown[]) => {
            if (query.includes('INSERT INTO "AccountChange"') && args.includes('session') && args.includes(originSessionId)) {
                sessionDeliveryHintPublished = true;
            }
            if (query.includes('FROM "ManagedMachine"')) return [];
            if (query.includes('UPDATE "Account"')) return [{ accountId, cursor: 2 }];
            if (query.includes('FROM "Account"')) return [{ id: accountId, seq: 2 }];
            return [{ id: runId }];
        },
        $executeRawUnsafe: async (_query: string, ...args: unknown[]) => {
            if (args.includes('session') && args.includes(originSessionId)) sessionDeliveryHintPublished = true;
            return 1;
        },
        account: {
            findUnique: async () => ({ id: accountId, seq: 1, publicKey: 'ab'.repeat(32), encryptionMode: 'plain',
                contentPublicKey: null, contentPublicKeySig: null, settings: null, settingsVersion: 0 }),
            update: async () => ({ seq: 2 }),
        },
        accountChange: {
            findUnique: async () => null,
            upsert: async ({ create }: { create?: { kind: string; entityId: string } }) => {
                if (create?.kind === 'session' && create.entityId === originSessionId) sessionDeliveryHintPublished = true;
                return {};
            },
        },
        session: {
            findMany: async () => [{ id: originSessionId, accountId }],
            findUnique: async () => ({ id: originSessionId, accountId }),
        },
        sessionGrant: { findMany: async () => [] },
        sessionShare: { findMany: async () => [] },
        automationRun: {
            findMany: async () => [run],
            findFirst: async () => run,
            findUnique: async () => run,
            findUniqueOrThrow: async () => ({ ...run, revision: revisionBumped ? 5 : 4 }),
            updateMany: async () => { revisionBumped = true; return { count: 1 }; },
        },
        automationTrigger: {
            findMany: async ({ where }: { where?: { sourceRunId?: unknown } }) => {
                if (where?.sourceRunId === runId) lifecycleTriggerChecks++;
                return [];
            },
        },
        sessionFollowEdge: { findMany: async () => [] },
        managedMachine: { findFirst: async () => null, findMany: async () => [] },
        workflowRunInvocation: {
            findFirst: async ({ where }: { where: { attempt?: unknown; lifecycle?: { in?: unknown } } }) => {
                if (where.lifecycle && typeof where.lifecycle === 'object' && 'in' in where.lifecycle) return null;
                return typeof where.attempt === 'object' ? null : invocation;
            },
            updateMany: async () => ({ count: 1 }),
            findUniqueOrThrow: async () => ({ ...invocation, lifecycle: 'needs_attention', contentRevision: 2n, contentEnvelope: nextEnvelope }),
        },
    };

    const result = await commitWorkflowInvocationFact({
        accountId, runId, machineId: 'm0', parentAttempt: 0,
        invocationId, invocationAttempt: 0n, expectedContentRevision: 1n,
        expectedLifecycle: 'running', lifecycle: 'needs_attention', contentEnvelope: nextEnvelope,
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });
    expect(result.parentRevision).toBe(5);
    expect(revisionBumped).toBe(true);
    expect(lifecycleTriggerChecks).toBe(1);
    expect(sessionDeliveryHintPublished).toBe(true);
});

it('rejects commits against a superseded seq-0 root invocation when a higher root attempt exists', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', `srv_${'a'.repeat(32)}`);
    const accountId = 'owner';
    const runId = '11111111-1111-4111-8111-111111111111';
    const rootInvocationId = '22222222-2222-4222-8222-222222222222';
    const recoveredRootId = '33333333-3333-4333-8333-333333333333';
    const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: rootInvocationId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
            blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootInvocationId },
    }));
    const now = new Date();
    const run = { id: runId, accountId, originKind: 'direct', automationId: null, causeKind: null,
        sourceArtifactId: null, visibleTeamId: null, originSessionId: null, producedSessionId: null,
        executionInputEnvelope: null, account: { encryptionMode: 'plain' }, workflowCustodyState: 'pending',
        state: 'running', revision: 2, attempt: 0, claimedByMachineId: 'm0', originDeliveryAckRevision: null,
        assignments: [{ machineId: 'm0' }] };
    const supersededRoot = { id: rootInvocationId, runId, sequence: 0n, parentRecordId: null, memberOrdinal: 0n,
        attempt: 0n, contentRevision: 0n, lifecycle: 'running', contentEnvelope: envelope, createdAt: now, updatedAt: now };
    boundary.tx = {
        $queryRawUnsafe: async (query: string) => {
            if (query.includes('FROM "ManagedMachine"')) return [];
            if (query.includes('FROM "Machine"')) return [{ accountId }];
            return [{ id: accountId }];
        },
        account: { findUnique: async () => ({ id: accountId, seq: 1, publicKey: 'ab'.repeat(32), encryptionMode: 'plain',
            contentPublicKey: null, contentPublicKeySig: null, settings: null, settingsVersion: 0 }) },
        automationRun: { findMany: async () => [run], findFirst: async () => run, findUniqueOrThrow: async () => run },
        automationTrigger: { findMany: async () => [] },
        sessionFollowEdge: { findMany: async () => [] },
        session: { findMany: async () => [] },
        machine: { findMany: async () => [{ accountId }] },
        managedMachine: { findFirst: async () => null, findMany: async () => [] },
        workflowRunInvocation: {
            findFirst: async ({ where }: { where: { attempt?: unknown } }) => {
                if (typeof where.attempt === 'object') return { id: recoveredRootId };
                return supersededRoot;
            },
        },
    };
    await expect(commitWorkflowInvocationFact({
        accountId, runId, machineId: 'm0', parentAttempt: 0,
        invocationId: rootInvocationId, invocationAttempt: 0n, expectedContentRevision: 0n,
        expectedLifecycle: 'running', lifecycle: 'running', contentEnvelope: envelope,
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    })).rejects.toMatchObject({ code: 'currentness_conflict' });
});

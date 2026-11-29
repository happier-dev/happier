import { afterEach, expect, it, vi } from 'vitest';
import { sealAutomationRunFailureDetailStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { WorkflowStoredContentEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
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
import { commitWorkflowInvocationFact, getCurrentWorkflowRunInvocation, getWorkflowRun, getWorkflowRunControl, getWorkflowRunInvocation, listWorkflowRunInvocations } from './workflowRunService';
import { acquireWorkflowPublicationLocksInTx } from './acquireWorkflowPublicationLocksInTx';
import { markAccountProjectionChanges } from '@/app/changes/markAccountChanged';
import { inTx } from '@/storage/inTx';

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
    expect(counts[0]).toBeLessThanOrEqual(10);
});

function retainedInvocationFixture() {
    const accountId = 'owner';
    const runId = '11111111-1111-4111-8111-111111111111';
    const invocationId = '22222222-2222-4222-8222-222222222222';
    const parentRecordId = '33333333-3333-4333-8333-333333333333';
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: invocationId, sequence: '1', parentRecordId, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'step', scope: [] },
            blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocationId },
    }));
    const now = new Date();
    const account = { id: accountId, seq: 1, publicKey: 'ab'.repeat(32), encryptionMode: 'plain',
        contentPublicKey: null, contentPublicKeySig: null, settings: null, settingsVersion: 0 };
    const run = { id: runId, accountId, account, sourceArtifactId: null, visibleTeamId: null,
        workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: 'accepted' as string | null, state: 'running', revision: 7,
        automationId: 'automation-1', errorCode: null as string | null, errorMessage: null as string | null };
    const invocation = { id: invocationId, runId, sequence: 1n, parentRecordId, memberOrdinal: 0n,
        attempt: 0n, contentRevision: 1n, lifecycle: 'running', contentEnvelope, createdAt: now, updatedAt: now };
    const parentRead = vi.fn(async ({ select, where }: {
        select: Record<string, unknown>;
        where?: { workflowCustodyState?: { not: null }; workflowAcceptedSnapshotEnvelope?: { not: null } };
    }) => {
        if (where?.workflowAcceptedSnapshotEnvelope && run.workflowAcceptedSnapshotEnvelope === null) return null;
        return Object.fromEntries(Object.entries(run).filter(([key]) => select[key]));
    });
    boundary.tx = {
        automationRun: { findMany: async (args: Parameters<typeof parentRead>[0]) => [await parentRead(args)],
            findFirst: parentRead, findUnique: parentRead },
        account: { findMany: async () => [account] },
        workflowRunDataKeyEnvelope: { findMany: async () => [] },
        workflowRunInvocation: { findFirst: async () => invocation },
    };
    return { invocation, parentRead, run, accountId, runId, invocationId, parentRecordId };
}

it('reads the admitted Workflow parent once per exact control or invocation intent', async () => {
    const { parentRead, run, accountId, runId, invocationId, parentRecordId } = retainedInvocationFixture();
    const exact = await getWorkflowRunInvocation({ accountId, runId, invocationId });
    expect(exact.invocation.parentRevision).toBe(7);
    const exactReads = parentRead.mock.calls.length;
    parentRead.mockClear();
    const current = await getCurrentWorkflowRunInvocation({ accountId, runId, parentRecordId, memberOrdinal: 0n });
    expect(current).toMatchObject({ parentRevision: 7, invocation: { index: { id: invocationId } } });
    const currentReads = parentRead.mock.calls.length;
    parentRead.mockClear();
    const control = await getWorkflowRunControl({ accountId, runId, projection: 'revision' });
    expect(control).toEqual({ run: { state: 'running', revision: 7 } });
    console.info('RETAINED_WORKFLOW_PARENT_READS', { exact: exactReads, current: currentReads, control: parentRead.mock.calls.length });
    expect([exactReads, currentReads, parentRead.mock.calls.length]).toEqual([1, 1, 1]);
    run.workflowAcceptedSnapshotEnvelope = null;
    await expect(getWorkflowRunControl({ accountId, runId, projection: 'revision' }))
        .rejects.toMatchObject({ code: 'run_not_found' });
    await expect(getWorkflowRunInvocation({ accountId: 'other', runId, invocationId }))
        .rejects.toMatchObject({ code: 'run_not_found' });
});

it('returns a failed Run’s private pre-execution refusal only on its requester’s exact content reads', async () => {
    const { run, accountId, runId, invocationId } = retainedInvocationFixture();
    const envelope = JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({ mode: 'plain',
        correspondence: { automationId: run.automationId, runId }, detail: 'Private detail',
        failureCause: { phase: 'workflow.trigger_admission', errorClass: 'Error', errorCode: 'target_unavailable',
            httpStatus: null, diagnostic: { reason: 'session_unavailable' } },
    }));
    Object.assign(run, { workflowAcceptedSnapshotEnvelope: null, state: 'failed', errorCode: 'target_unavailable', errorMessage: envelope });
    const reads = (actor: string) => [
        () => getWorkflowRun({ accountId: actor, runId }),
        () => getWorkflowRunInvocation({ accountId: actor, runId, invocationId }),
        () => listWorkflowRunInvocations({ accountId: actor, runId, progressEnvelopes: true, pageByteLimit: 4096 }),
    ];
    for (const read of reads(accountId)) {
        await expect(read()).rejects.toMatchObject({ code: 'target_unavailable',
            preExecutionFailure: { automationId: run.automationId, envelope } });
    }
    for (const read of reads('machine-owner-other-account')) {
        await expect(read()).rejects.toMatchObject({ code: 'run_not_found' });
    }
});

it('validates the stored outer envelope schema once per disclosed invocation', async () => {
    const { invocation, accountId, runId, invocationId } = retainedInvocationFixture();
    const outer = vi.spyOn(createStoredReadSchema(WorkflowStoredContentEnvelopeV1Schema)._zod, 'run');
    try {
        const result = await getWorkflowRunInvocation({ accountId, runId, invocationId });
        expect(result.invocation.contentEnvelope).toBe(invocation.contentEnvelope);
        console.info('RETAINED_WORKFLOW_OUTER_ENVELOPE_PARSES', outer.mock.calls.length);
        expect(outer).toHaveBeenCalledTimes(1);
        invocation.contentEnvelope = '{"t":"encrypted","c":3}';
        await expect(getWorkflowRunInvocation({ accountId, runId, invocationId })).rejects.toMatchObject({ code: 'invalid_input' });
        invocation.contentEnvelope = '{';
        await expect(getWorkflowRunInvocation({ accountId, runId, invocationId })).rejects.toMatchObject({ code: 'invalid_input' });
    } finally {
        outer.mockRestore();
    }
});

it('runs the Workflow publication audience census once per transaction without reading executionInputEnvelope and replays on concurrent membership growth', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', `srv_${'a'.repeat(32)}`);
    const accountId = 'owner';
    const newcomerId = 'new-team-member';
    const runId = '11111111-1111-4111-8111-111111111111';
    const selectKeys: Array<Record<string, unknown>> = [];
    let audienceRunReads = 0;
    let attempt = 0;
    const run = {
        id: runId, accountId, originKind: 'direct', automationId: null, causeKind: null,
        sourceArtifactId: 'artifact-1', visibleTeamId: 'team-1', originSessionId: null, producedSessionId: null,
        account: { encryptionMode: 'plain' }, workflowCustodyState: 'pending',
        assignments: [{ machineId: 'm0' }],
    };
    boundary.tx = {
        $queryRawUnsafe: async (query: string, ...args: unknown[]) => {
            if (query.includes('FROM "ManagedMachine"')) return [];
            if (query.includes('UPDATE "Account"')) {
                return attempt <= 1
                    ? [{ accountId, cursor: 2 }]
                    : [{ accountId: newcomerId, cursor: 2 }, { accountId, cursor: 2 }];
            }
            if (query.includes('FROM "Account"')) return [{ id: accountId }, { id: newcomerId }];
            return [{ id: runId }];
        },
        $executeRawUnsafe: async () => 1,
        automationRun: {
            findMany: async ({ select }: { select: Record<string, unknown> }) => {
                audienceRunReads++;
                selectKeys.push(select);
                return [run];
            },
        },
        automationTrigger: { findMany: async () => [] },
        sessionFollowEdge: { findMany: async () => [] },
        managedMachine: { findFirst: async () => null, findMany: async () => [] },
        artifactGrant: { findMany: async () => [{ teamId: 'team-1' }] },
        artifact: {
            findMany: async () => {
                const memberships = attempt <= 1
                    ? [{ accountId, status: 'active', account: { status: 'active' } }]
                    : [
                        { accountId, status: 'active', account: { status: 'active' } },
                        { accountId: newcomerId, status: 'active', account: { status: 'active' } },
                    ];
                return [{
                    id: 'artifact-1',
                    accountId,
                    account: { encryptionMode: 'plain' },
                    grants: [{ principalKind: 'team', teamId: 'team-1', accountId: null, team: { archivedAt: null, memberships } }],
                }];
            },
        },
        teamMembership: {
            findMany: async () => attempt === 1
                ? [{ teamId: 'team-1', accountId, role: 'owner', status: 'active', account: { status: 'active' }, team: { id: 'team-1', archivedAt: null, deletedAt: null } }]
                : [
                    { teamId: 'team-1', accountId, role: 'owner', status: 'active', account: { status: 'active' }, team: { id: 'team-1', archivedAt: null, deletedAt: null } },
                    { teamId: 'team-1', accountId: newcomerId, role: 'member', status: 'active', account: { status: 'active' }, team: { id: 'team-1', archivedAt: null, deletedAt: null } },
                ],
        },
        account: {
            update: async () => ({ seq: 2 }),
            findMany: async () => [{ id: accountId, seq: 2 }, { id: newcomerId, seq: 2 }],
        },
        accountChange: { upsert: async () => ({}), createMany: async () => ({ count: 1 }) },
    };

    // 1. Steady-state transaction: exactly 1 audience census, never selecting executionInputEnvelope.
    attempt = 1;
    await inTx(async tx => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId, runIds: [runId] });
        await markAccountProjectionChanges(tx, 'account', new Map([[`workflow-run:${runId}`, [accountId]]]));
    });
    expect(audienceRunReads).toBe(1);
    expect(selectKeys[0]).not.toHaveProperty('executionInputEnvelope');

    // 2. Concurrent membership growth discovered at publication replays cleanly and succeeds on attempt 2.
    audienceRunReads = 0;
    attempt = 0;
    await inTx(async tx => {
        attempt++;
        await acquireWorkflowPublicationLocksInTx(tx, { accountId, runIds: [runId] });
        // Simulate a concurrent membership commit discovered by domain publication on attempt 1.
        await markAccountProjectionChanges(tx, 'account', new Map([[`workflow-run:${runId}`, [accountId, newcomerId]]]));
    });
    expect(attempt).toBe(2);
    expect(audienceRunReads).toBe(2);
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
    expect(counts.triggerScans).toBe(1);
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

it('filters listWorkflowRunInvocations by lifecycle without CAST(lifecycle AS TEXT) on Postgres', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    const { runId, accountId, parentRecordId } = retainedInvocationFixture();
    const rawSqls: string[] = [];
    boundary.tx = {
        ...boundary.tx,
        $queryRaw: async (query: { strings?: readonly string[]; sql?: string }) => {
            rawSqls.push(query.sql ?? (query.strings ?? []).join('?'));
            return [];
        },
    };
    await listWorkflowRunInvocations({
        accountId,
        runId,
        parentRecordIds: [parentRecordId],
        lifecycles: ['running', 'completed'],
        pageByteLimit: 4096,
    });
    expect(rawSqls.length).toBe(1);
    expect(rawSqls[0]).not.toMatch(/CAST\s*\(\s*"lifecycle"/i);
    expect(rawSqls[0]).toContain('"WorkflowInvocationLifecycle"[]');
});

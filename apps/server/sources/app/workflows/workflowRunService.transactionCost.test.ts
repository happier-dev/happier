import { afterEach, expect, it, vi } from 'vitest';
import { sealAutomationRunFailureDetailStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { WorkflowStoredContentEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';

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
import { admitWorkflowInvocations, commitWorkflowInvocationFact, getCurrentWorkflowRunInvocation, getWorkflowRun, getWorkflowRunControl, getWorkflowRunInvocation, listWorkflowRunInvocations, transitionWorkflowRun } from './workflowRunService';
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
    expect(counts[0]).toBeLessThanOrEqual(11);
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
        workflowRunDestination: { findMany: async () => [] },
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

it.each(['target_unavailable', 'invalid_input'] as const)('returns a failed Run’s private %s refusal only on its requester’s exact content reads', async (errorCode) => {
    const { run, accountId, runId, invocationId } = retainedInvocationFixture();
    const envelope = JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({ mode: 'plain',
        correspondence: { automationId: run.automationId, runId }, detail: 'Private detail',
        failureCause: { phase: 'workflow.trigger_admission', errorClass: 'Error', errorCode, httpStatus: null,
            ...(errorCode === 'target_unavailable' ? { diagnostic: { reason: 'session_unavailable' as const } }
                : { workflowInputReason: 'unknown_field' as const }) },
    }));
    Object.assign(run, { workflowAcceptedSnapshotEnvelope: null, state: 'failed', errorCode, errorMessage: envelope });
    const reads = (actor: string) => [
        () => getWorkflowRun({ accountId: actor, runId }),
        () => getWorkflowRunInvocation({ accountId: actor, runId, invocationId }),
        () => listWorkflowRunInvocations({ accountId: actor, runId, progressEnvelopes: true, pageByteLimit: 4096 }),
    ];
    for (const read of reads(accountId)) {
        await expect(read()).rejects.toMatchObject({ code: errorCode,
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

it('admits a batch of Workflow invocations via single createMany without serial INSERTs or replacement contentEnvelope over-fetch', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', `srv_${'a'.repeat(32)}`);
    const accountId = 'owner';
    const runId = '11111111-1111-4111-8111-111111111111';
    const parentRecordId = '33333333-3333-4333-8333-333333333333';
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId },
        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: parentRecordId, nextSequence: '6', frontier: { nextBlockOrdinal: 0, paused: false } },
    }));
    const invocations = Array.from({ length: 5 }, (_, index) => {
        const id = `44444444-4444-4444-8444-44444444440${index}`;
        const replaces = index < 2
            ? { id: `55555555-5555-4555-8555-55555555550${index}`, attempt: 0n, contentRevision: 1n }
            : undefined;
        const attempt = replaces ? 1n : 0n;
        const sequence = BigInt(index + 1);
        const memberOrdinal = BigInt(index);
        return {
            id,
            sequence,
            parentRecordId,
            memberOrdinal,
            lifecycle: 'pending' as const,
            ...(replaces ? { replaces } : {}),
            contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain',
                binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
                    recordId: id, sequence: sequence.toString(), parentRecordId,
                    memberOrdinal: memberOrdinal.toString(), attempt: attempt.toString() },
                progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: `step-${index}`, scope: [] },
                    blockKind: 'step', attempt: attempt.toString(), logicalInvocationRecordId: replaces ? replaces.id : id,
                    ...(replaces ? { previousAttemptRecordId: replaces.id } : {}) },
            })),
        };
    });
    const now = new Date();
    const run = {
        id: runId, accountId, originKind: 'direct', automationId: null, causeKind: null,
        sourceArtifactId: null, visibleTeamId: null, originSessionId: null, producedSessionId: null,
        managedCreationId: null, finishedAt: null, attentionSeenFailureAt: null,
        account: { encryptionMode: 'plain' }, workflowCustodyState: 'pending',
        state: 'running', revision: 2, attempt: 0, claimedByMachineId: 'm0', originDeliveryAckRevision: null,
        workflowCheckpointEnvelope: checkpointEnvelope, workflowCheckpointEnvelopeBytes: null,
        assignments: [{ machineId: 'm0' }],
    };

    let createCalls = 0;
    let createManyCalls = 0;
    let slotProbes = 0;
    const replacementSelects: Array<Record<string, unknown>> = [];
    boundary.tx = {
        $queryRawUnsafe: async (query: string) => {
            if (query.includes('FROM "ManagedMachine"')) return [];
            if (query.includes('UPDATE "Account"')) return [{ accountId, cursor: 2 }];
            if (query.includes('FROM "Account"')) return [{ id: accountId, seq: 2 }];
            return [{ id: runId }];
        },
        $executeRawUnsafe: async () => 1,
        account: {
            findUnique: async () => ({ id: accountId, seq: 1, publicKey: 'ab'.repeat(32), encryptionMode: 'plain',
                contentPublicKey: null, contentPublicKeySig: null, settings: null, settingsVersion: 0 }),
            update: async () => ({ seq: 2 }),
        },
        accountChange: { upsert: async () => ({}), createMany: async () => ({ count: 1 }) },
        automationRun: {
            findMany: async () => [run],
            findFirst: async () => run,
            updateMany: async () => ({ count: 1 }),
        },
        automationTrigger: { findMany: async () => [] },
        sessionFollowEdge: { findMany: async () => [] },
        managedMachine: { findFirst: async () => null, findMany: async () => [] },
        workflowRunInvocation: {
            findMany: async ({ where, select }: { where?: { id?: { in?: string[] }; OR?: unknown[] }; select?: Record<string, unknown> }) => {
                if (where?.id?.in) return [];
                if (where?.OR) {
                    if (select) replacementSelects.push(select);
                    return [0, 1].map((index) => ({
                        id: `55555555-5555-4555-8555-55555555550${index}`,
                        runId,
                        sequence: BigInt(index + 1),
                        parentRecordId,
                        memberOrdinal: BigInt(index),
                        attempt: 0n,
                        contentRevision: 1n,
                        lifecycle: 'waiting_for_review',
                        createdAt: now,
                        updatedAt: now,
                    }));
                }
                return [];
            },
            findFirst: async ({ where }: { where?: { OR?: unknown[]; attempt?: unknown } }) => {
                if (where?.OR || (where?.attempt && typeof where.attempt === 'object')) slotProbes++;
                return null;
            },
            count: async ({ where }: { where?: { id?: { in?: string[] } } }) => (where?.id?.in ? where.id.in.length : 0),
            aggregate: async () => ({ _max: { sequence: 0n } }),
            updateMany: async () => ({ count: 1 }),
            create: async ({ data }: { data: Record<string, unknown> }) => {
                createCalls++;
                return { ...data, contentRevision: 0n, createdAt: now, updatedAt: now };
            },
            createMany: async ({ data }: { data: unknown[] }) => {
                createManyCalls++;
                return { count: data.length };
            },
        },
    };

    const result = await admitWorkflowInvocations({
        accountId, runId, machineId: 'm0', parentAttempt: 0, expectedRevision: 2,
        checkpointEnvelope, invocations,
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });
    console.info('DP1_4_ADMIT_COUNTS', { createCalls, createManyCalls, slotProbes });
    expect(result.disposition).toBe('created');
    expect(result.invocations).toHaveLength(5);
    expect(createCalls).toBe(0);
    expect(createManyCalls).toBe(1);
    expect(slotProbes).toBe(1);
    expect(replacementSelects.length).toBe(1);
    expect(replacementSelects[0]).not.toHaveProperty('contentEnvelope');
});

it('parks a Workflow Run for Review and transitions invocations without contentEnvelope or Run blob over-fetch', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', `srv_${'a'.repeat(32)}`);
    const accountId = 'owner';
    const runId = '11111111-1111-4111-8111-111111111111';
    const parentRecordId = '33333333-3333-4333-8333-333333333333';
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId },
        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: parentRecordId, nextSequence: '14', frontier: { nextBlockOrdinal: 0, paused: false } },
    }));
    const now = new Date();
    const run = {
        id: runId, accountId, originKind: 'direct', automationId: null, causeKind: null,
        automationScopeCaptured: false, automationScopeSessionId: null,
        sourceArtifactId: null, visibleTeamId: null, originSessionId: null, producedSessionId: null,
        managedCreationId: null, finishedAt: null, attentionSeenFailureAt: null,
        account: { encryptionMode: 'plain' }, workflowCustodyState: 'pending',
        state: 'running', errorCode: null, revision: 5, attempt: 0, claimedByMachineId: 'm0',
        originDeliveryAckRevision: null, createdAt: now, updatedAt: now,
        workflowCheckpointEnvelope: checkpointEnvelope, workflowCheckpointEnvelopeBytes: null,
        resultEnvelope: null, resultEnvelopeBytes: null,
        assignments: [{ machineId: 'm0' }],
        workflowInvocations: [{ id: parentRecordId }],
        _count: { workflowInvocations: 1 },
    };
    const transitionIds = Array.from({ length: 4 }, (_, index) => `66666666-6666-4666-8666-66666666660${index}`);
    const runSelects: Array<Record<string, unknown>> = [];
    const parkableSelects: Array<Record<string, unknown>> = [];
    const transitionSelects: Array<Record<string, unknown>> = [];
    let currentSlotProbes = 0;

    boundary.tx = {
        $queryRawUnsafe: async (query: string) => {
            if (query.includes('FROM "ManagedMachine"')) return [];
            if (query.includes('UPDATE "Account"')) return [{ accountId, cursor: 2 }];
            if (query.includes('FROM "Account"')) return [{ id: accountId, seq: 2 }];
            return [{ id: runId }];
        },
        $executeRawUnsafe: async () => 1,
        account: {
            findUnique: async () => ({ id: accountId, seq: 1, publicKey: 'ab'.repeat(32), encryptionMode: 'plain',
                contentPublicKey: null, contentPublicKeySig: null, settings: null, settingsVersion: 0 }),
            update: async () => ({ seq: 2 }),
        },
        accountChange: { upsert: async () => ({}), createMany: async () => ({ count: 1 }) },
        automationRun: {
            findMany: async () => [run],
            findFirst: async ({ select }: { select?: Record<string, unknown> }) => {
                if (select) runSelects.push(select);
                return run;
            },
            updateMany: async () => ({ count: 1 }),
        },
        automationTrigger: { findMany: async () => [] },
        sessionFollowEdge: { findMany: async () => [] },
        managedMachine: { findFirst: async () => null, findMany: async () => [] },
        workflowRunInvocation: {
            findMany: async ({ where, select }: { where?: { lifecycle?: { in?: string[] }; id?: { in?: string[] }; OR?: unknown[] }; select?: Record<string, unknown> }) => {
                if (where?.lifecycle?.in) {
                    if (select) parkableSelects.push(select);
                    return [0, 1, 2].map((index) => ({
                        id: `77777777-7777-4777-8777-77777777770${index}`,
                        runId,
                        sequence: BigInt(index + 1),
                        parentRecordId,
                        memberOrdinal: BigInt(index),
                        attempt: 0n,
                        contentRevision: 1n,
                        lifecycle: 'waiting_for_review',
                        createdAt: now,
                        updatedAt: now,
                    }));
                }
                if (where?.OR) {
                    currentSlotProbes++;
                    return [];
                }
                if (where?.id?.in) {
                    if (select) transitionSelects.push(select);
                    return transitionIds.map((id, index) => ({
                        id,
                        runId,
                        sequence: BigInt(index + 10),
                        parentRecordId,
                        memberOrdinal: BigInt(index + 10),
                        attempt: 0n,
                        contentRevision: 2n,
                        lifecycle: 'running',
                        createdAt: now,
                        updatedAt: now,
                    }));
                }
                return [];
            },
            findFirst: async ({ where }: { where?: { OR?: unknown[]; attempt?: unknown } }) => {
                if (where?.OR || (where?.attempt && typeof where.attempt === 'object')) currentSlotProbes++;
                return null;
            },
            updateMany: async () => ({ count: 1 }),
        },
    };

    const result = await transitionWorkflowRun({
        accountId, runId, machineId: 'm0', parentAttempt: 0, expectedRevision: 5,
        state: 'waiting_for_review',
        checkpointEnvelope,
        invocationTransitions: transitionIds.map((id) => ({
            id, expectedLifecycle: 'running' as const, lifecycle: 'completed' as const, expectedContentRevision: 2n,
        })),
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });
    console.info('DP1_4_SERVER3_PARK_TRANSITION', { currentSlotProbes, parkableSelects, transitionSelects });
    expect(result.state).toBe('waiting_for_review');
    expect(currentSlotProbes).toBe(2);
    expect(parkableSelects.length).toBe(1);
    expect(parkableSelects[0]).not.toHaveProperty('contentEnvelope');
    expect(transitionSelects.length).toBe(1);
    expect(transitionSelects[0]).not.toHaveProperty('contentEnvelope');
    expect(runSelects.length).toBeGreaterThanOrEqual(1);
    for (const select of runSelects) {
        expect(select).not.toHaveProperty('workflowAcceptedSnapshotEnvelope');
        expect(select).not.toHaveProperty('executionInputEnvelope');
    }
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

it('dispatches progress, frontier continuation, and plain usage reads concurrently inside getWorkflowRun (W8-X-2)', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    const accountId = 'owner';
    const runId = '11111111-1111-4111-8111-111111111111';
    const rootId = '22222222-2222-4222-8222-222222222222';
    const stepId = '33333333-3333-4333-8333-333333333333';
    const now = new Date();
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        acceptedSnapshot: await materializeWorkflowAcceptedSnapshotFixture({
            definition: {
                version: 1,
                inputs: [],
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
                blocks: [{ kind: 'step', id: 'step-1', document: { text: 'Check', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
            },
            context: {
                source: { kind: 'inline' },
                inputs: {},
                machineId: 'm0',
                executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: 'm0', directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct' },
                authorization: { principal: { kind: 'host' } },
            },
        }),
    }));
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
            blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
    }));
    const stepEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: stepId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'step-1', scope: [] },
            blockKind: 'step', attempt: '0', logicalInvocationRecordId: stepId,
            execution: { kind: 'session_ready', sessionId: 'sess-1' },
            usage: { inputTokens: 120, outputTokens: 30, costUsd: 0.01 } },
    }));
    const account = { id: accountId, seq: 1, publicKey: 'ab'.repeat(32), encryptionMode: 'plain',
        contentPublicKey: null, contentPublicKeySig: null, settings: null, settingsVersion: 0 };
    const run = {
        id: runId, accountId, account, managedCreationId: null, sourceArtifactId: null, visibleTeamId: null,
        originKind: 'direct', automationId: null, automationScopeCaptured: false, automationScopeSessionId: null,
        originSessionId: null, causeKind: null, causeSessionId: null, causeRunId: null, causeTriggerId: null,
        causeEventId: null, state: 'interrupted', errorCode: null, errorMessage: null, revision: 3, attempt: 0,
        claimedByMachineId: 'm0', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
        attentionSeenFailureAt: null, createdAt: now, updatedAt: now, scheduledAt: null, startedAt: now, finishedAt: null,
        workflowAcceptedSnapshotEnvelope: acceptedEnvelope, workflowCheckpointEnvelope: null, workflowCheckpointEnvelopeBytes: null,
        executionInputEnvelope: null, resultEnvelope: null, resultEnvelopeBytes: null,
        assignments: [{ machineId: 'm0' }], workflowInvocations: [{ id: rootId }],
        _count: { workflowInvocations: 0 },
    };
    const rootRow = { id: rootId, runId, sequence: 0n, parentRecordId: null, memberOrdinal: 0n,
        attempt: 0n, contentRevision: 0n, lifecycle: 'running', contentEnvelope: rootEnvelope, createdAt: now, updatedAt: now };
    const stepRow = { id: stepId, runId, sequence: 1n, parentRecordId: rootId, memberOrdinal: 0n,
        attempt: 0n, contentRevision: 0n, lifecycle: 'completed', contentEnvelope: stepEnvelope, createdAt: now, updatedAt: now };

    let inFlight = 0;
    let maxInFlight = 0;
    const trackConcurrent = async <T>(fn: () => T): Promise<T> => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        try {
            return fn();
        } finally {
            inFlight -= 1;
        }
    };

    boundary.tx = {
        automationRun: {
            findFirst: async () => run,
            findUnique: async () => run,
        },
        account: { findMany: async () => [account] },
        workflowRunDataKeyEnvelope: { findMany: async () => [] },
        workflowRunDestination: { findMany: async () => [] },
        workflowRunInvocation: {
            groupBy: async () => trackConcurrent(() => []),
            findMany: async ({ select, where }: { select?: Record<string, unknown>; where?: Record<string, unknown> }) => {
                // Destination envelopes query inside readWorkflowRunProjectionProgressInTx (runs after root fetch)
                if (where && 'rootRecordId' in where) return [];
                // Frontier continuation query: selects lifecycle without contentEnvelope
                if (select && 'lifecycle' in select && !('contentEnvelope' in select)) {
                    return trackConcurrent(() => [rootRow, stepRow]);
                }
                // Plain usage summary query: selects contentEnvelope without lifecycle
                if (select && 'contentEnvelope' in select && !('lifecycle' in select)) {
                    return trackConcurrent(() => [rootRow, stepRow]);
                }
                // Root/held progress query
                return [rootRow];
            },
        },
    };

    const result = await getWorkflowRun({ accountId, runId, includeUsage: true });
    expect(maxInFlight).toBe(3);
    expect(result.run.id).toBe(runId);
    expect(result.run.invocationAttentionRequired).toBe(false);
    expect(result.run.availability.resumeBoundary).toBe(true);
    expect(result.run.usageSummary).toMatchObject({ inputTokens: 120, outputTokens: 30, costUsd: 0.01 });
    expect(result.rootProgress?.index.id).toBe(rootId);
    expect(result.heldProgress).toBeNull();
});

it('skips dead watcher, follow, managed-wake, and duplicate Team recipient queries on non-terminal non-attention commitWorkflowInvocationFact while keeping them for terminal runs', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', `srv_${'a'.repeat(32)}`);
    const accountId = 'owner';
    const memberId = 'team-member';
    const runId = '11111111-1111-4111-8111-111111111111';
    const parentRecordId = '33333333-3333-4333-8333-333333333333';
    const invocationId = '22222222-2222-4222-8222-222222222222';
    const makeEnvelope = (blockId: string) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: invocationId, sequence: '1', parentRecordId, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: [] },
            blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocationId },
    }));
    const prevEnvelope = makeEnvelope('step-running');
    const nextEnvelope = makeEnvelope('step-completed');
    const now = new Date();

    const runScenario = async (runState: 'running' | 'failed') => {
        const counts = {
            triggerScans: 0,
            followScans: 0,
            automationScans: 0,
            managedWakeScans: 0,
            recipientGrantScans: 0,
            teamMembershipScans: 0,
        };
        const run = {
            id: runId, accountId, originKind: 'automation', automationId: 'auto-1', causeKind: null,
            sourceArtifactId: 'artifact-1', visibleTeamId: 'team-1', originSessionId: null, producedSessionId: null,
            managedCreationId: null, finishedAt: runState === 'failed' ? now : null, attentionSeenFailureAt: null,
            account: { encryptionMode: 'plain' }, workflowCustodyState: 'pending',
            state: runState, revision: 4, attempt: 0, claimedByMachineId: 'm0', originDeliveryAckRevision: null,
            assignments: [{ machineId: 'm0' }],
        };
        const invocation = {
            id: invocationId, runId, sequence: 1n, parentRecordId, memberOrdinal: 0n,
            attempt: 0n, contentRevision: 1n, lifecycle: 'running', contentEnvelope: prevEnvelope, createdAt: now, updatedAt: now,
        };
        boundary.tx = {
            $queryRawUnsafe: async (query: string) => {
                if (query.includes('FROM "ManagedMachine"')) { counts.managedWakeScans++; return []; }
                if (query.includes('UPDATE "Account"')) return [{ accountId, cursor: 2 }, { accountId: memberId, cursor: 2 }];
                if (query.includes('FROM "Account"')) return [{ id: accountId, seq: 2 }, { id: memberId, seq: 2 }];
                return [{ id: runId }];
            },
            $executeRawUnsafe: async () => 1,
            account: {
                findUnique: async () => ({ id: accountId, seq: 1, publicKey: 'ab'.repeat(32), encryptionMode: 'plain',
                    contentPublicKey: null, contentPublicKeySig: null, settings: null, settingsVersion: 0 }),
                update: async () => ({ seq: 2 }),
            },
            accountChange: { upsert: async () => ({}), createMany: async () => ({ count: 2 }) },
            automation: { findMany: async () => { counts.automationScans++; return []; } },
            automationRun: {
                findMany: async () => [run],
                findFirst: async () => run,
                findUnique: async () => run,
                findUniqueOrThrow: async () => run,
            },
            automationTrigger: { findMany: async () => { counts.triggerScans++; return []; } },
            sessionFollowEdge: {
                findMany: async () => { counts.followScans++; return []; },
                updateMany: async () => ({ count: 0 }),
            },
            managedMachine: {
                findFirst: async () => { counts.managedWakeScans++; return null; },
                findMany: async () => { counts.managedWakeScans++; return []; },
            },
            artifactGrant: {
                findMany: async () => { counts.recipientGrantScans++; return [{ teamId: 'team-1' }]; },
            },
            artifact: {
                findMany: async () => [{
                    id: 'artifact-1',
                    accountId,
                    account: { encryptionMode: 'plain' },
                    grants: [{
                        principalKind: 'team', teamId: 'team-1', accountId: null,
                        team: {
                            archivedAt: null,
                            memberships: [
                                { accountId, status: 'active', account: { status: 'active' } },
                                { accountId: memberId, status: 'active', account: { status: 'active' } },
                            ],
                        },
                    }],
                }],
            },
            teamMembership: {
                findMany: async () => {
                    counts.teamMembershipScans++;
                    return [
                        { teamId: 'team-1', accountId, role: 'owner', status: 'active', account: { status: 'active' }, team: { id: 'team-1', archivedAt: null, deletedAt: null } },
                        { teamId: 'team-1', accountId: memberId, role: 'member', status: 'active', account: { status: 'active' }, team: { id: 'team-1', archivedAt: null, deletedAt: null } },
                    ];
                },
            },
            workflowRunInvocation: {
                findFirst: async ({ where }: { where: { attempt?: unknown; lifecycle?: { in?: unknown } } }) => {
                    if (where.lifecycle && typeof where.lifecycle === 'object' && 'in' in where.lifecycle) return null;
                    return typeof where.attempt === 'object' ? null : invocation;
                },
                updateMany: async () => ({ count: 1 }),
            },
        };
        await commitWorkflowInvocationFact({
            accountId, runId, machineId: 'm0', parentAttempt: 0,
            invocationId, invocationAttempt: 0n, expectedContentRevision: 1n,
            expectedLifecycle: 'running', lifecycle: 'completed', contentEnvelope: nextEnvelope,
            accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        });
        return counts;
    };

    const nonTerminal = await runScenario('running');
    expect(nonTerminal.triggerScans).toBe(0);
    expect(nonTerminal.followScans).toBe(0);
    expect(nonTerminal.automationScans).toBe(0);
    expect(nonTerminal.managedWakeScans).toBe(0);
    // Team recipient resolution runs once in the lock census and is reused by markWorkflowRunChangedTx.
    expect(nonTerminal.recipientGrantScans).toBe(1);
    expect(nonTerminal.teamMembershipScans).toBe(1);

    const terminal = await runScenario('failed');
    // Terminal runs still run full watcher + follow + managed-wake locks while reusing cached Team recipients.
    expect(terminal.triggerScans).toBeGreaterThanOrEqual(1);
    expect(terminal.followScans).toBeGreaterThanOrEqual(1);
    expect(terminal.recipientGrantScans).toBe(1);
    expect(terminal.teamMembershipScans).toBe(1);
});

it('skips dead census and attention queries in admitWorkflowInvocations for pending/skipped and admitting while preserving admitting delivery hints', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', `srv_${'a'.repeat(32)}`);
    const accountId = 'owner';
    const runId = '11111111-1111-4111-8111-111111111111';
    const parentRecordId = '33333333-3333-4333-8333-333333333333';
    const originSessionId = 'session-origin-1';
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId },
        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: parentRecordId, nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } },
    }));

    const runAdmit = async (lifecycle: 'pending' | 'admitting') => {
        const id = '44444444-4444-4444-8444-444444444401';
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain',
            binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
                recordId: id, sequence: '1', parentRecordId, memberOrdinal: '0', attempt: '0' },
            progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'step-0', scope: [] },
                blockKind: 'step', attempt: '0', logicalInvocationRecordId: id },
        }));
        const run = {
            id: runId, accountId, originKind: 'automation', automationId: 'auto-1', causeKind: null,
            sourceArtifactId: null, visibleTeamId: null, originSessionId, producedSessionId: null,
            managedCreationId: null, finishedAt: null, attentionSeenFailureAt: null,
            account: { encryptionMode: 'plain' }, workflowCustodyState: 'pending',
            state: 'running', revision: 2, attempt: 0, claimedByMachineId: 'm0', originDeliveryAckRevision: 1,
            workflowCheckpointEnvelope: checkpointEnvelope, workflowCheckpointEnvelopeBytes: null,
            assignments: [{ machineId: 'm0' }],
        };
        const counts = {
            triggerScans: 0,
            followScans: 0,
            automationScans: 0,
            managedWakeScans: 0,
            automationRunFindFirst: 0,
            attentionScans: 0,
            sessionDeliveryHintPublished: false,
        };
        boundary.tx = {
            $queryRawUnsafe: async (query: string, ...args: unknown[]) => {
                if (query.includes('INSERT INTO "AccountChange"') && args.includes('session') && args.includes(originSessionId)) {
                    counts.sessionDeliveryHintPublished = true;
                }
                if (query.includes('FROM "ManagedMachine"')) { counts.managedWakeScans++; return []; }
                if (query.includes('UPDATE "Account"')) return [{ accountId, cursor: 2 }];
                if (query.includes('FROM "Account"')) return [{ id: accountId, seq: 2 }];
                return [{ id: runId }];
            },
            $executeRawUnsafe: async (_query: string, ...args: unknown[]) => {
                if (args.includes('session') && args.includes(originSessionId)) counts.sessionDeliveryHintPublished = true;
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
                    if (create?.kind === 'session' && create.entityId === originSessionId) counts.sessionDeliveryHintPublished = true;
                    return {};
                },
                createMany: async () => ({ count: 1 }),
            },
            session: {
                findMany: async () => [{ id: originSessionId, accountId }],
                findUnique: async () => ({ id: originSessionId, accountId }),
            },
            sessionGrant: { findMany: async () => [] },
            sessionShare: { findMany: async () => [] },
            automation: { findMany: async () => { counts.automationScans++; return []; } },
            automationRun: {
                fields: boundary.fields,
                findMany: async () => [run],
                findFirst: async () => { counts.automationRunFindFirst++; return run; },
                updateMany: async () => ({ count: 1 }),
            },
            automationTrigger: { findMany: async () => { counts.triggerScans++; return []; } },
            sessionFollowEdge: {
                findMany: async ({ where }: { where?: { sourceWorkflowRunId?: unknown } }) => {
                    if (where?.sourceWorkflowRunId !== undefined) counts.followScans++;
                    return [];
                },
            },
            managedMachine: {
                findFirst: async () => { counts.managedWakeScans++; return null; },
                findMany: async () => { counts.managedWakeScans++; return []; },
            },
            workflowRunInvocation: {
                findMany: async () => [],
                findFirst: async ({ where }: { where?: { lifecycle?: { in?: unknown } } }) => {
                    if (where?.lifecycle && typeof where.lifecycle === 'object' && 'in' in where.lifecycle) {
                        counts.attentionScans++;
                    }
                    return null;
                },
                count: async ({ where }: { where?: { id?: { in?: string[] } } }) => (where?.id?.in ? where.id.in.length : 0),
                aggregate: async () => ({ _max: { sequence: 0n } }),
                createMany: async ({ data }: { data: unknown[] }) => ({ count: data.length }),
            },
        };
        const result = await admitWorkflowInvocations({
            accountId, runId, machineId: 'm0', parentAttempt: 0, expectedRevision: 2,
            checkpointEnvelope,
            invocations: [{ id, sequence: 1n, parentRecordId, memberOrdinal: 0n, lifecycle, contentEnvelope }],
            accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        });
        expect(result.disposition).toBe('created');
        expect(result.parentRevision).toBe(3);
        return counts;
    };

    const pendingCounts = await runAdmit('pending');
    expect(pendingCounts.triggerScans).toBe(0);
    expect(pendingCounts.followScans).toBe(0);
    expect(pendingCounts.automationScans).toBe(0);
    expect(pendingCounts.managedWakeScans).toBe(0);
    expect(pendingCounts.attentionScans).toBe(0);
    expect(pendingCounts.automationRunFindFirst).toBe(1);
    expect(pendingCounts.sessionDeliveryHintPublished).toBe(false);

    const admittingCounts = await runAdmit('admitting');
    expect(admittingCounts.triggerScans).toBe(0);
    expect(admittingCounts.followScans).toBe(0);
    expect(admittingCounts.automationScans).toBe(0);
    // Direct `admitting` avoids re-reading AutomationRun + invocation attention after write, while keeping delivery hint.
    expect(admittingCounts.automationRunFindFirst).toBe(1);
    expect(admittingCounts.attentionScans).toBe(1);
    expect(admittingCounts.sessionDeliveryHintPublished).toBe(true);
});

it('skips full key census in getWorkflowRunControl for control and revision while preserving access refusal and encryptionMode validation', async () => {
    const accountId = 'owner';
    const runId = '11111111-1111-4111-8111-111111111111';
    const rootId = '22222222-2222-4222-8222-222222222222';
    const plainRootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
            blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
    }));
    const now = new Date();
    const account = { id: accountId, seq: 1, publicKey: 'ab'.repeat(32), encryptionMode: 'plain' as string,
        contentPublicKey: null, contentPublicKeySig: null, settings: null, settingsVersion: 0 };
    const run = {
        id: runId, accountId, account, sourceArtifactId: 'artifact-1', visibleTeamId: 'team-1',
        workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: 'accepted' as string | null,
        state: 'running', revision: 9,
    };
    const rootInvocation = {
        id: rootId, runId, sequence: 0n, parentRecordId: null, memberOrdinal: 0n,
        attempt: 0n, contentRevision: 0n, lifecycle: 'running', contentEnvelope: plainRootEnvelope, createdAt: now, updatedAt: now,
    };
    const counts = {
        keyEnvelopeScans: 0,
        accountFindMany: 0,
        artifactGrantScans: 0,
        teamMembershipScans: 0,
    };
    boundary.tx = {
        automationRun: {
            findUnique: async ({ where }: { where?: { workflowAcceptedSnapshotEnvelope?: { not: null } } }) => {
                if (where?.workflowAcceptedSnapshotEnvelope && run.workflowAcceptedSnapshotEnvelope === null) return null;
                return run;
            },
        },
        account: {
            findMany: async () => { counts.accountFindMany++; return [account]; },
        },
        workflowRunDataKeyEnvelope: {
            findMany: async () => { counts.keyEnvelopeScans++; return []; },
        },
        artifactGrant: {
            findMany: async () => { counts.artifactGrantScans++; return []; },
        },
        teamMembership: {
            findMany: async () => { counts.teamMembershipScans++; return []; },
        },
        workflowRunInvocation: {
            findFirst: async () => rootInvocation,
        },
    };

    const rev = await getWorkflowRunControl({ accountId, runId, projection: 'revision' });
    expect(rev).toEqual({ run: { state: 'running', revision: 9 } });

    const ctrl = await getWorkflowRunControl({ accountId, runId, projection: 'control' });
    expect(ctrl.run).toEqual({ state: 'running', revision: 9 });
    expect(ctrl.rootProgress?.index.id).toBe(rootId);
    expect(counts.keyEnvelopeScans).toBe(0);
    expect(counts.accountFindMany).toBe(0);
    expect(counts.artifactGrantScans).toBe(0);
    expect(counts.teamMembershipScans).toBe(0);

    // Inconsistent E2EE account (missing content key binding) fails closed with content_unavailable on both control and revision.
    account.encryptionMode = 'e2ee';
    await expect(getWorkflowRunControl({ accountId, runId, projection: 'control' }))
        .rejects.toMatchObject({ code: 'content_unavailable' });
    await expect(getWorkflowRunControl({ accountId, runId, projection: 'revision' }))
        .rejects.toMatchObject({ code: 'content_unavailable' });

    // Invalid encryptionMode fails closed with content_unavailable.
    account.encryptionMode = 'broken';
    await expect(getWorkflowRunControl({ accountId, runId, projection: 'control' }))
        .rejects.toMatchObject({ code: 'content_unavailable' });

    // Non-owner without Team grant is still refused.
    account.encryptionMode = 'plain';
    await expect(getWorkflowRunControl({ accountId: 'outsider', runId, projection: 'control' }))
        .rejects.toMatchObject({ code: 'run_not_found' });
    expect(counts.keyEnvelopeScans).toBe(0);
    expect(counts.accountFindMany).toBe(0);
});

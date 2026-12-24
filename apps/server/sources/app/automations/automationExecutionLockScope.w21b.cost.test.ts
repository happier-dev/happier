import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    serializeAutomationRunExecutionRecipeV1,
    serializeWorkflowStoredContentEnvelopeV1,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    materializeWorkflowAcceptedSnapshotV1,
} from '@happier-dev/protocol';
import type { Tx } from '@/storage/inTx';

const boundary = await vi.hoisted(async () => ({
    tx: {} as Record<string, unknown>,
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

import { claimAutomationRun } from './automationClaimService';
import { failAutomationRun, startAutomationRun, succeedAutomationRun } from './automationRunService';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { inTx } from '@/storage/inTx';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

function createPgMockTx(params: Readonly<{
    accountId: string;
    machineId: string;
    installationId: string;
    automationId: string;
    runId: string;
    executionInputEnvelope: string;
    causeKind: 'manual' | 'trigger';
    causeTriggerKind?: 'schedule' | null;
    state: 'queued' | 'claimed' | 'running';
    originKind?: 'automation' | 'direct';
    workflowCustodyState?: 'pending' | null;
    workflowAcceptedSnapshotEnvelope?: string | null;
}>) {
    const now = new Date();
    const counts = {
        accountReads: 0,
        automationReads: 0,
        automationTriggerReads: 0,
        automationRunFindMany: 0,
        automationRunFindFirst: 0,
        automationRunUpdateMany: 0,
        automationRunEventCreate: 0,
        sessionFollowEdgeReads: 0,
        accountSessionFollowReads: 0,
        managedMachineReads: 0,
        machineReads: 0,
        rawQueries: 0,
        rawUnsafeQueries: 0,
        audienceAccountSelects: 0,
        audienceAssignmentsSelects: 0,
        legacyEnvelopeBatchReads: 0,
    };

    const runRow = {
        id: params.runId,
        accountId: params.accountId,
        automationId: params.originKind === 'direct' ? null : params.automationId,
        originKind: params.originKind ?? 'automation',
        originSessionId: null,
        cloudSiteId: null,
        cloudJobKind: null,
        cloudScheduledPostId: null,
        cloudTeamId: null,
        cloudMediaHandoffs: null,
        cloudGrowthTarget: null,
        claimedByWorkerId: null,
        triggerId: params.causeTriggerKind === 'schedule' ? '00000000-0000-4000-8000-000000000001' : null,
        causeKind: params.originKind === 'direct' ? null : params.causeKind,
        causeTriggerKind: params.causeTriggerKind ?? null,
        causeTriggerRevision: params.causeTriggerKind === 'schedule' ? 1 : null,
        causeOccurredAt: now,
        causeEventPluginId: null,
        causeEventLocalId: null,
        causeScheduledFor: params.causeTriggerKind === 'schedule' ? now : null,
        causeSessionLifecycleEvent: null,
        causeSourceSessionId: null,
        causeSourceTurnId: null,
        causeSourceProjectId: null,
        causeRunLifecycleEvidenceJson: null,
        causeActionEvidenceJson: null,
        causeOriginRunId: null,
        causeSessionLifecycleRequestId: null,
        causeSessionLifecycleRequestKind: null,
        causeSessionLifecycleAttentionKind: null,
        causeSessionLifecyclePolicyKind: null,
        causeSessionLifecycleConfiguredCount: null,
        occurrenceKey: params.causeTriggerKind === 'schedule' ? 'A'.repeat(43) : null,
        causeSourceSelectorId: null,
        legacyManualIdempotencyKey: null,
        occurrenceEvidenceEqualityTag: null,
        triggerEvidenceEnvelope: null,
        executionInputEnvelope: params.executionInputEnvelope,
        workflowCustodyState: params.workflowCustodyState ?? null,
        workflowAcceptedSnapshotEnvelope: params.workflowAcceptedSnapshotEnvelope ?? null,
        workflowResumeRequestedRevision: null,
        workflowCheckpointEnvelope: null,
        workflowCheckpointEnvelopeBytes: null,
        executionDispatchState: null,
        executionAttempt: 0,
        executionDispatchCommittedAt: null,
        executionDispatchDueAt: null,
        executionNativeRunId: null,
        executionNativeCallId: null,
        executionNativeSidechainId: null,
        resultEnvelope: null,
        resultEnvelopeBytes: null,
        replyContextEnvelope: null,
        replyHandoffActionPluginId: null,
        replyHandoffActionLocalId: null,
        replyHandoffTargetMachineId: null,
        replyHandoffTargetMachineInstallationId: null,
        replyHandoffTargetMaterializationId: null,
        replyHandoffId: null,
        replyHandoffState: 'none',
        replyHandoffAttempt: 0,
        replyHandoffDueAt: null,
        state: params.state,
        revision: 1,
        attempt: params.state === 'queued' ? 0 : 1,
        scheduledAt: now,
        dueAt: now,
        claimedAt: params.state === 'queued' ? null : now,
        startedAt: params.state === 'running' ? now : null,
        finishedAt: null,
        claimedByMachineId: params.state === 'queued' ? null : params.machineId,
        leaseExpiresAt: params.state === 'queued' ? null : new Date(now.getTime() + 60_000),
        summaryCiphertext: null,
        errorCode: null,
        errorMessage: null,
        producedSessionId: null,
        managedCreationId: null,
        sourceArtifactId: null,
        visibleTeamId: null,
        automationScopeCaptured: false,
        automationScopeSessionId: null,
        originDeliveryAckRevision: null,
        attentionSeenFailureAt: null,
        createdAt: now,
        updatedAt: now,
        account: { encryptionMode: 'plain' },
        assignments: [{
            machineId: params.machineId,
            priority: 0,
            admittedMachineInstallationId: params.installationId,
            admittedMachineRole: 'owner',
        }],
        automation: params.originKind === 'direct' ? null : {
            id: params.automationId,
            name: 'W21B Rule',
            enabled: true,
            targetType: 'execution_run',
            templateCiphertext: params.executionInputEnvelope,
            workflowDefinitionId: null,
            scopeSessionId: null,
            maxConcurrentRuns: null,
        },
    };

    const tx: Record<string, unknown> = {
        $queryRaw: async (query: unknown) => {
            counts.rawQueries += 1;
            const sql = Array.isArray(query)
                ? query.join('?')
                : typeof query === 'object' && query !== null
                    ? ('sql' in query
                        ? String((query as { sql: unknown }).sql)
                        : 'strings' in query && Array.isArray((query as { strings: unknown }).strings)
                            ? (query as { strings: string[] }).strings.join('?')
                            : '')
                    : '';
            if (sql.trim() === 'SHOW statement_timeout') return [{ statement_timeout: '0' }];
            if (sql.includes('UPDATE "Account"')) return [{ accountId: params.accountId, seq: 2, cursor: 2 }];
            return [];
        },
        $queryRawUnsafe: async (query: string) => {
            counts.rawUnsafeQueries += 1;
            if (query.includes('UPDATE "Account"') || query.includes('AccountChange')) return [{ accountId: params.accountId, seq: 2, cursor: 2 }];
            if (query.includes('FROM "Machine"')) return [{ accountId: params.accountId }];
            return [{ id: params.accountId }];
        },
        account: {
            findUnique: async () => {
                counts.accountReads += 1;
                return {
                    id: params.accountId,
                    seq: 1,
                    publicKey: 'ab'.repeat(32),
                    encryptionMode: 'plain',
                    contentPublicKey: null,
                    contentPublicKeySig: null,
                };
            },
            update: async () => ({ seq: 2 }),
        },
        accountEncryptionTransition: {
            findUnique: async () => null,
        },
        accountChange: {
            upsert: async () => ({ cursor: 2 }),
        },
        simpleCache: {
            findUnique: async () => null,
        },
        machine: {
            findFirst: async () => {
                counts.machineReads += 1;
                return {
                    id: params.machineId,
                    accountId: params.accountId,
                    installationId: params.installationId,
                    revokedAt: null,
                    replacedByMachineId: null,
                    account: { encryptionMode: 'plain' },
                };
            },
            findMany: async () => {
                counts.managedMachineReads += 1;
                return [];
            },
        },
        managedMachine: {
            findMany: async () => {
                counts.managedMachineReads += 1;
                return [];
            },
        },
        automation: {
            // The rule whose freed place may wake a computer; it takes no lock.
            findUnique: async () => ({ scopeSessionId: null, armedWorkflowGrant: null }),
            findMany: async () => {
                counts.automationReads += 1;
                return [];
            },
        },
        automationTrigger: {
            findMany: async () => {
                counts.automationTriggerReads += 1;
                return [];
            },
            findFirst: async () => null,
        },
        sessionFollowEdge: {
            findMany: async () => {
                counts.sessionFollowEdgeReads += 1;
                return [];
            },
        },
        accountSessionFollow: {
            findMany: async () => {
                counts.accountSessionFollowReads += 1;
                return [];
            },
        },
        automationWorkerClaimReceipt: {
            findUnique: async () => null,
            create: async () => ({ id: 'receipt-1' }),
        },
        automationRun: {
            findMany: async (args: { select?: Record<string, unknown> }) => {
                counts.automationRunFindMany += 1;
                if (args?.select) {
                    const keys = Object.keys(args.select);
                    if (keys.length === 1 && args.select.id === true) {
                        return [{ id: params.runId }];
                    }
                    if (keys.length === 2 && args.select.id === true && args.select.executionInputEnvelope === true) {
                        counts.legacyEnvelopeBatchReads += 1;
                        return [{ id: params.runId, executionInputEnvelope: params.executionInputEnvelope }];
                    }
                    if ('account' in args.select) counts.audienceAccountSelects += 1;
                    if ('assignments' in args.select && !('executionInputEnvelope' in args.select)) {
                        counts.audienceAssignmentsSelects += 1;
                    }
                }
                return [runRow];
            },
            findFirst: async () => {
                counts.automationRunFindFirst += 1;
                return runRow;
            },
            updateMany: async () => {
                counts.automationRunUpdateMany += 1;
                return { count: 1 };
            },
        },
        automationRunEvent: {
            create: async () => {
                counts.automationRunEventCreate += 1;
                return { id: 'ev-1' };
            },
        },
    };

    return { tx, counts };
}

describe('W21-B PG publication-lock scope collapse on Automation & Workflow run transitions', () => {
    const accountId = 'acct-w21b-pg';
    const machineId = 'mach-w21b-pg';
    const installationId = 'inst-w21b-pg';
    const automationId = 'auto-w21b-pg';
    const runId = 'run-w21b-pg';

    const serializedActionRecipe = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        triggerEvidence: null,
        target: { kind: 'contributedAction', action: { pluginId: 'com.w21b.jobs', localId: 'run' } },
        template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: {} } } },
        assignmentMachineIds: [machineId],
    });
    if (serializedActionRecipe.kind !== 'available') throw new Error('Invalid action recipe');
    const actionEnvelope = serializedActionRecipe.serialized;

    it('WF-06 claimAutomationRun (execution) avoids watcher, follow, managed-wake, and legacy-pending-input audience scans on PG', async () => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
        const { tx, counts } = createPgMockTx({
            accountId, machineId, installationId, automationId, runId,
            executionInputEnvelope: actionEnvelope,
            causeKind: 'manual',
            state: 'queued',
        });
        boundary.tx = tx;

        const res = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 60_000,
            scope: 'execution',
            recipeFeaturePolicy: { workflowsEnabled: true },
            verifiedMachine: { accountId, kind: 'persistent', installationId, encryptionMode: 'plain' },
            claimRequest: { machineInstallationId: installationId, nonce: 'n-1', expiresAt: new Date(Date.now() + 60_000) },
        });

        console.info('W21B_PG_WF06_CLAIM_COUNTS', counts);
        expect(res.run?.id).toBe(runId);
        expect(counts.automationTriggerReads).toBe(0);
        expect(counts.automationReads).toBe(0);
        expect(counts.sessionFollowEdgeReads).toBe(0);
        expect(counts.accountSessionFollowReads).toBe(0);
        expect(counts.managedMachineReads).toBe(0);
        expect(counts.legacyEnvelopeBatchReads).toBe(0);
        expect(counts.audienceAccountSelects).toBe(0);
        expect(counts.audienceAssignmentsSelects).toBe(0);
    });

    it('WF-08b claimAutomationRun (direct workflow) avoids watcher, follow, managed-wake, and legacy-pending-input audience scans on PG', async () => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
        const matSnap = await materializeWorkflowAcceptedSnapshotV1({
            definition: {
                version: 1,
                inputs: [],
                defaults: {},
                blocks: [{
                    kind: 'wait',
                    id: 'step-1',
                    document: { text: 'Wait', references: [], attachments: [] },
                    result: { kind: 'text' },
                }],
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
            admission: { kind: 'user' },
            effects: { resolveTargetAvailability: async () => true },
        });
        if (!matSnap.ok) throw new Error('Snapshot materialization failed');
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: 'plain',
                binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
                acceptedSnapshot: matSnap.snapshot,
            }),
        );

        const { tx, counts } = createPgMockTx({
            accountId, machineId, installationId, automationId, runId,
            executionInputEnvelope: actionEnvelope,
            causeKind: 'manual',
            state: 'queued',
            originKind: 'direct',
            workflowCustodyState: 'pending',
            workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
        });
        boundary.tx = tx;

        const res = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 60_000,
            scope: 'workflow',
            recipeFeaturePolicy: { workflowsEnabled: true },
            verifiedMachine: { accountId, kind: 'persistent', installationId, encryptionMode: 'plain' },
            claimRequest: { machineInstallationId: installationId, nonce: 'n-2', expiresAt: new Date(Date.now() + 60_000) },
        });

        console.info('W21B_PG_WF08B_CLAIM_WF_COUNTS', counts);
        expect(res.run?.id).toBe(runId);
        expect(counts.automationTriggerReads).toBe(0);
        expect(counts.automationReads).toBe(0);
        expect(counts.sessionFollowEdgeReads).toBe(0);
        expect(counts.accountSessionFollowReads).toBe(0);
        expect(counts.managedMachineReads).toBe(0);
        expect(counts.legacyEnvelopeBatchReads).toBe(0);
        expect(counts.audienceAccountSelects).toBe(0);
        expect(counts.audienceAssignmentsSelects).toBe(0);
    });

    it('WF-07 startAutomationRun avoids watcher, follow, managed-wake, and legacy-pending-input audience scans on PG', async () => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
        const { tx, counts } = createPgMockTx({
            accountId, machineId, installationId, automationId, runId,
            executionInputEnvelope: actionEnvelope,
            causeKind: 'manual',
            state: 'claimed',
        });
        boundary.tx = tx;

        const started = await startAutomationRun({
            accountId,
            runId,
            machineId,
            attempt: 1,
            accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        });

        console.info('W21B_PG_WF07_START_COUNTS', counts);
        expect(started?.run.state).toBe('running');
        expect(counts.automationTriggerReads).toBe(0);
        expect(counts.automationReads).toBe(0);
        expect(counts.sessionFollowEdgeReads).toBe(0);
        expect(counts.accountSessionFollowReads).toBe(0);
        expect(counts.managedMachineReads).toBe(0);
        expect(counts.legacyEnvelopeBatchReads).toBe(0);
        expect(counts.audienceAccountSelects).toBe(0);
        expect(counts.audienceAssignmentsSelects).toBe(0);
    });

    it('WF-19 succeedAutomationRun & failAutomationRun skip watcher/follow/managed-wake/legacy-pending-input scans for non-schedule runs, while keeping schedule-cause automation audience lock', async () => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');

        // Manual run -> 0 watcher/automation/follow/managed/legacy scans.
        const manualSucceed = createPgMockTx({
            accountId, machineId, installationId, automationId, runId,
            executionInputEnvelope: actionEnvelope,
            causeKind: 'manual',
            state: 'running',
        });
        boundary.tx = manualSucceed.tx;
        const succeeded = await succeedAutomationRun({
            accountId,
            runId,
            machineId,
            attempt: 1,
            accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
            resultEnvelope: null,
        });
        console.info('W21B_PG_WF19_SUCCEED_COUNTS', manualSucceed.counts);
        expect(succeeded?.state).toBe('succeeded');
        expect(manualSucceed.counts.automationTriggerReads).toBe(0);
        expect(manualSucceed.counts.automationReads).toBe(0);
        expect(manualSucceed.counts.sessionFollowEdgeReads).toBe(0);
        expect(manualSucceed.counts.accountSessionFollowReads).toBe(0);
        expect(manualSucceed.counts.managedMachineReads).toBe(0);
        expect(manualSucceed.counts.legacyEnvelopeBatchReads).toBe(0);
        expect(manualSucceed.counts.audienceAccountSelects).toBe(0);
        expect(manualSucceed.counts.audienceAssignmentsSelects).toBe(0);

        // Manual fail -> same lean lock scope.
        const manualFail = createPgMockTx({
            accountId, machineId, installationId, automationId, runId,
            executionInputEnvelope: actionEnvelope,
            causeKind: 'manual',
            state: 'running',
        });
        boundary.tx = manualFail.tx;
        const failed = await failAutomationRun({
            accountId,
            runId,
            machineId,
            attempt: 1,
            accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
            errorCode: 'worker_failed',
        });
        console.info('W21B_PG_FAIL_COUNTS', manualFail.counts);
        expect(failed?.state).toBe('failed');
        expect(manualFail.counts.automationTriggerReads).toBe(0);
        expect(manualFail.counts.automationReads).toBe(0);
        expect(manualFail.counts.sessionFollowEdgeReads).toBe(0);
        expect(manualFail.counts.accountSessionFollowReads).toBe(0);
        expect(manualFail.counts.managedMachineReads).toBe(0);
        expect(manualFail.counts.legacyEnvelopeBatchReads).toBe(0);

        // Schedule-cause run -> STILL locks automation shared summary audience (automationReads === 1), while still skipping follow/managed/legacy/runLifecycle watchers.
        const schedSucceed = createPgMockTx({
            accountId, machineId, installationId, automationId, runId,
            executionInputEnvelope: actionEnvelope,
            causeKind: 'trigger',
            causeTriggerKind: 'schedule',
            state: 'running',
        });
        boundary.tx = schedSucceed.tx;
        const schedRes = await succeedAutomationRun({
            accountId,
            runId,
            machineId,
            attempt: 1,
            accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
            resultEnvelope: null,
        });
        expect(schedRes?.state).toBe('succeeded');
        expect(schedSucceed.counts.automationReads).toBe(1);
        expect(schedSucceed.counts.automationTriggerReads).toBe(0);
        expect(schedSucceed.counts.sessionFollowEdgeReads).toBe(0);
        expect(schedSucceed.counts.accountSessionFollowReads).toBe(0);
        expect(schedSucceed.counts.managedMachineReads).toBe(0);
        expect(schedSucceed.counts.legacyEnvelopeBatchReads).toBe(0);
    });

    it('acquireWorkflowPublicationLocksInTx widens safely if a later call in the same TX needs legacyPendingInputSessions or full watchers', async () => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
        const { tx, counts } = createPgMockTx({
            accountId, machineId, installationId, automationId, runId,
            executionInputEnvelope: actionEnvelope,
            causeKind: 'manual',
            state: 'running',
        });
        boundary.tx = tx;

        await inTx(async (activeTx: Tx) => {
            await acquireWorkflowPublicationLocksInTx(activeTx, {
                accountId,
                runIds: [runId],
                includeWatchers: false,
                includeFollowDestinations: false,
                includeManagedWakes: false,
                includeLegacyPendingInputSessions: false,
                includeWorkflowRunRecipients: false,
            });
            expect(counts.legacyEnvelopeBatchReads).toBe(0);
            expect(counts.sessionFollowEdgeReads).toBe(0);

            // Widening call in same TX must re-run census for the newly required flags.
            await acquireWorkflowPublicationLocksInTx(activeTx, {
                accountId,
                runIds: [runId],
            });
            expect(counts.legacyEnvelopeBatchReads).toBe(1);
            expect(counts.sessionFollowEdgeReads).toBe(1);
        });
    });
});

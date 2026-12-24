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

import { serializeAutomationRunExecutionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { inTx } from '@/storage/inTx';
import { claimAutomationRun } from './automationClaimService';
import { settleAutomationReplyHandoffsForRevokedMachineTx } from './automationReplyHandoffService';

afterEach(() => {
    vi.unstubAllEnvs();
    boundary.tx = {};
});

describe('W12-L Automations claim & reply-handoff cost contracts', () => {
    it('bounds claim candidate discovery and memoizes scoped trigger locks across queued runs', async () => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');

        const accountId = 'acc-1';
        const machineId = 'machine-1';
        const machineInstallationId = 'install-1';
        const automationId = 'auto-1';
        const busyTriggerId = 'trigger-busy';
        const freeTriggerId = 'trigger-free';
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

        const makeCandidate = (id: string, triggerId: string) => ({
            id,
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
            automation: { scopeSessionId, maxConcurrentRuns: null },
            leaseExpiresAt: null,
            dueAt: now,
            assignments: [{ machineId, admittedMachineInstallationId: machineInstallationId, admittedMachineRole: 'owner' }],
        });

        // 15 queued runs on an already-active scoped trigger, followed by 1 claimable run on a free trigger.
        const allCandidates = [
            ...Array.from({ length: 15 }, (_, index) => makeCandidate(`run-busy-${index}`, busyTriggerId)),
            makeCandidate('run-free-1', freeTriggerId),
        ];

        const observedTakes: Array<number | undefined> = [];
        let scopedTriggerLocks = 0;
        let scopedActiveChecks = 0;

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
                if (sql.trim() === 'SHOW statement_timeout') return [{ statement_timeout: '0' }];
                if (sql.includes('UPDATE "Account"')) return [{ accountId, seq: 2, cursor: 2 }];
                return [];
            },
            $queryRawUnsafe: async (query: string) => {
                if (query.includes('UPDATE "Account"') || query.includes('AccountChange')) return [{ accountId, seq: 2, cursor: 2 }];
                return [{ id: accountId }];
            },
            $executeRawUnsafe: async () => 0,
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
                findFirst: async () => ({
                    id: machineId,
                    accountId,
                    installationId: machineInstallationId,
                    account: { encryptionMode: 'plain' },
                }),
            },
            session: {
                findFirst: async () => ({ id: scopeSessionId }),
            },
            automationTrigger: {
                findMany: async () => [],
                updateMany: async (args: { where?: { id?: string } }) => {
                    scopedTriggerLocks += 1;
                    return { count: args?.where?.id === busyTriggerId ? 1 : 0 };
                },
                findUniqueOrThrow: async () => ({ revision: 1, remainingOccurrences: null }),
                findFirst: async () => ({ id: freeTriggerId }),
            },
            automationRun: {
                findMany: async (args: { skip?: number; take?: number; where?: { id?: { in?: string[] } }; select?: Record<string, unknown> }) => {
                    if (args?.select && 'causeKind' in args.select && !('executionInputEnvelope' in args.select)) {
                        const ids = args.where?.id?.in;
                        if (ids) return allCandidates.filter((candidate) => ids.includes(candidate.id));
                        observedTakes.push(args.take);
                        const start = args.skip ?? 0;
                        const end = args.take === undefined ? allCandidates.length : start + args.take;
                        return allCandidates.slice(start, end);
                    }
                    if (args?.select && 'executionInputEnvelope' in args.select) {
                        const allowedIds = args.where?.id?.in ? new Set(args.where.id.in) : null;
                        return allowedIds ? allCandidates.filter((candidate) => allowedIds.has(candidate.id)) : allCandidates;
                    }
                    return [];
                },
                findFirst: async (args: { where?: { triggerId?: string; state?: unknown } }) => {
                    if (args?.where?.triggerId === busyTriggerId) {
                        scopedActiveChecks += 1;
                        return { id: 'run-already-running' };
                    }
                    return null;
                },
                findUnique: async () => ({
                    ...allCandidates.at(-1)!,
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
                }),
                updateMany: async () => ({ count: 1 }),
            },
            automationWorkerClaimReceipt: {
                findUnique: async () => null,
                create: async () => ({ id: 'receipt-1' }),
            },
            sessionFollowEdge: { findMany: async () => [] },
            managedMachine: { findMany: async () => [] },
        };

        const claimed = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            recipeFeaturePolicy: { workflowsEnabled: true },
        });

        expect(claimed.run?.id).toBe('run-free-1');
        // Candidate discovery must page with a bounded take rather than unbounded findMany.
        expect(observedTakes.every((take) => typeof take === 'number' && take > 0 && take <= 32)).toBe(true);
        // 15 queued candidates on the same busy scoped trigger must lock/check it ONCE, not 15 times!
        expect(scopedTriggerLocks).toBeLessThanOrEqual(2);
        expect(scopedActiveChecks).toBe(1);
    });

    it('batches revoked-machine reply handoff settlement instead of N per-row findUnique/event/change writes', async () => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'sqlite');
        vi.stubEnv('HAPPY_DB_PROVIDER', 'sqlite');
        const accountId = 'acc-1';
        const machineId = 'machine-revoked';
        const now = new Date();
        const candidateCount = 25;

        const candidates = Array.from({ length: candidateCount }, (_, index) => ({
            id: `run-handoff-${index}`,
            replyHandoffState: index % 2 === 0 ? 'ready' : 'handingOff',
            replyHandoffAttempt: index % 2 === 0 ? 0 : 1,
        }));

        const settledRows = candidates.map((candidate, index) => ({
            id: candidate.id,
            automationId: `auto-${index % 5}`,
            accountId,
            originKind: 'automation',
            state: 'succeeded',
            revision: 2,
            attempt: 1,
            scheduledAt: now,
            dueAt: now,
            claimedAt: now,
            startedAt: now,
            finishedAt: now,
            updatedAt: now,
            createdAt: now,
            claimedByMachineId: machineId,
            leaseExpiresAt: null,
            summaryCiphertext: null,
            errorCode: null,
            errorMessage: null,
            resultEnvelope: null,
            resultEnvelopeBytes: null,
            replyHandoffState: index % 2 === 0 ? 'suppressed' : 'blocked',
            replyHandoffAttempt: candidate.replyHandoffAttempt,
            replyHandoffDueAt: null,
            replyHandoffId: `handoff-${index}`,
        }));

        let findUniqueCalls = 0;
        let findManyCalls = 0;
        let eventCreateCalls = 0;
        let eventCreateManyCalls = 0;
        let accountUpdateCalls = 0;

        boundary.tx = {
            $queryRaw: async () => [],
            $queryRawUnsafe: async (query: string) => {
                if (query.includes('UPDATE "Account"')) {
                    accountUpdateCalls += 1;
                    return [{ id: accountId, seq: 100 }];
                }
                if (query.includes('FROM "Account"')) return [{ id: accountId, seq: 100 }];
                return [];
            },
            $executeRawUnsafe: async (query: string) => {
                if (query.includes('UPDATE') && query.includes('Account')) {
                    accountUpdateCalls += 1;
                    return 1;
                }
                return candidateCount;
            },
            account: {
                findMany: async () => [{ id: accountId, seq: 100 }],
                update: async () => {
                    accountUpdateCalls += 1;
                    return { seq: 100 };
                },
            },
            accountChange: {
                upsert: async () => ({ cursor: 100 }),
                createMany: async () => ({ count: candidateCount }),
                deleteMany: async () => ({ count: 0 }),
            },
            automationRun: {
                findMany: async (args: { select?: Record<string, unknown> }) => {
                    findManyCalls += 1;
                    if (args?.select && 'automationId' in args.select) {
                        return settledRows;
                    }
                    return candidates;
                },
                findUnique: async () => {
                    findUniqueCalls += 1;
                    return settledRows[0];
                },
                updateMany: async () => ({ count: Math.ceil(candidateCount / 2) }),
            },
            automationRunEvent: {
                create: async () => {
                    eventCreateCalls += 1;
                    return { id: 'ev' };
                },
                createMany: async () => {
                    eventCreateManyCalls += 1;
                    return { count: Math.floor(candidateCount / 2) };
                },
            },
        };

        await inTx(async (tx) => {
            await settleAutomationReplyHandoffsForRevokedMachineTx({
                tx,
                accountId,
                machineId,
                now,
            });
        });

        expect(findUniqueCalls).toBe(0);
        expect(findManyCalls).toBe(2);
        expect(eventCreateCalls).toBe(0);
        expect(eventCreateManyCalls).toBe(1);
        // Batch publication bumps Account.seq ONCE instead of 25 times.
        expect(accountUpdateCalls).toBeLessThanOrEqual(1);
    });
});

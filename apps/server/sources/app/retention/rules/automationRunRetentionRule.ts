import type { Prisma } from '@prisma/client';

import { markAccountChanged, markAccountProjectionChanges } from '@/app/changes/markAccountChanged';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import {
    automationRunCustodyTerminalWhere,
    finalizeDeletedAutomationsWithoutRetainedRunsTx,
    readAutomationLiveCauseRunIdsTx,
} from '@/app/automations/automationCrudService';
import { emitAutomationUpsert } from '@/app/automations/automationChangePublisher';
import type { RetentionPolicy } from '@/app/retention/config/retentionPolicyTypes';
import type { RetentionRule } from '@/app/retention/runtime/retentionRuleRegistry';
import { publishDeletedWorkflowRunsFollowWakesInTx } from '@/app/session/follow/changes';
import { db } from '@/storage/db';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

const ACCOUNT_DEFAULT_AUTOMATION_RUN_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const automationRunRetentionCandidateSelect = {
    // Retention needs only its deletion fence and the parent/account policy
    // facts. Private execution, trigger, result, and reply envelopes remain
    // with the Run detail/custody owners and are never materialized by a sweep.
    id: true,
    accountId: true,
    automationId: true,
    finishedAt: true,
    revision: true,
    automation: {
        select: {
            id: true,
            templateVersion: true,
            enabled: true,
            deletedAt: true,
            updatedAt: true,
        },
    },
    account: {
        select: {
            automationRunRetention: true,
        },
    },
} satisfies Prisma.AutomationRunSelect;

type AutomationRunRetentionCandidate = Prisma.AutomationRunGetPayload<{
    select: typeof automationRunRetentionCandidateSelect;
}>;

function readOperatorAutomationRunRetentionDays(policy: RetentionPolicy): number | null {
    const domain = policy.domains.automationRuns;
    return policy.enabled && domain.mode === 'delete_older_than'
        ? domain.days
        : null;
}

function ageCutoff(now: Date, days: number): Date {
    return new Date(now.getTime() - days * DAY_MS);
}

function automationRunAgeRetentionWhere(
    policy: RetentionPolicy,
    now: Date,
): readonly Prisma.AutomationRunWhereInput[] {
    const operatorDays = readOperatorAutomationRunRetentionDays(policy);
    const defaultDays = operatorDays === null
        ? ACCOUNT_DEFAULT_AUTOMATION_RUN_RETENTION_DAYS
        : Math.min(ACCOUNT_DEFAULT_AUTOMATION_RUN_RETENTION_DAYS, operatorDays);
    const ageWhere: Prisma.AutomationRunWhereInput[] = [{
        account: { automationRunRetention: 'thirtyDays' },
        finishedAt: { lt: ageCutoff(now, defaultDays) },
    }];
    if (operatorDays !== null) {
        ageWhere.push({
            account: { automationRunRetention: 'keepForever' },
            finishedAt: { lt: ageCutoff(now, operatorDays) },
        });
    }
    return ageWhere;
}

function isAutomationRunEligibleForDeletion(
    run: AutomationRunRetentionCandidate,
    policy: RetentionPolicy,
    now: Date,
): boolean {
    if (run.finishedAt === null) return false;
    const operatorDays = readOperatorAutomationRunRetentionDays(policy);
    const retentionDays = run.account.automationRunRetention === 'thirtyDays'
        ? (operatorDays === null
            ? ACCOUNT_DEFAULT_AUTOMATION_RUN_RETENTION_DAYS
            : Math.min(ACCOUNT_DEFAULT_AUTOMATION_RUN_RETENTION_DAYS, operatorDays))
        : run.account.automationRunRetention === 'keepForever'
            ? operatorDays
            : null;
    return retentionDays !== null
        && run.finishedAt.getTime() < ageCutoff(now, retentionDays).getTime();
}

const automationRunDeletionSelect = {
    ...automationRunRetentionCandidateSelect,
    accountFollows: { select: { accountId: true } },
    sessionFollowEdges: {
        where: { relation: 'follower' },
        select: { destinationSession: { select: { accountId: true } } },
    },
} satisfies Prisma.AutomationRunSelect;

type AutomationRunDeletionRow = Prisma.AutomationRunGetPayload<{
    select: typeof automationRunDeletionSelect;
}>;

/**
 * Re-reads, CAS-deletes, and publishes follow/change invalidations for an
 * Account's eligible expired Runs in fixed-statement batches instead of per row.
 */
async function deleteAutomationRunHistoriesInTx(
    tx: Tx,
    accountId: string,
    candidates: readonly AutomationRunRetentionCandidate[],
    policy: RetentionPolicy,
    now: Date,
    shouldContinue?: () => boolean,
): Promise<number> {
    const candidateIds = [...new Set(candidates.map((candidate) => candidate.id))];
    if (candidateIds.length === 0) return 0;

    const currentRows: AutomationRunDeletionRow[] = [];
    for (const idChunk of portableQueryChunks({ values: candidateIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        if (shouldContinue && !shouldContinue()) break;
        const loaded = await tx.automationRun.findMany({
            where: { id: { in: [...idChunk] }, accountId },
            select: automationRunDeletionSelect,
        });
        for (const row of loaded) {
            if (isAutomationRunEligibleForDeletion(row, policy, now)) {
                currentRows.push(row);
            }
        }
    }
    if (currentRows.length === 0) return 0;

    let removed = 0;
    const deletedRows: AutomationRunDeletionRow[] = [];
    const terminalWhere = automationRunCustodyTerminalWhere();
    for (const chunk of portableQueryChunks({ values: currentRows, bindingsPerValue: 2, fixedBindings: 16 })) {
        if (shouldContinue && !shouldContinue()) break;
        const deleted = await tx.automationRun.deleteMany({
            where: {
                accountId,
                ...terminalWhere,
                OR: chunk.map((row) => ({ id: row.id, revision: row.revision })),
            },
        });
        if (deleted.count === 0) continue;
        removed += deleted.count;
        if (deleted.count === chunk.length) {
            deletedRows.push(...chunk);
        } else {
            // Concurrent writer raced a subset of this chunk; exclude surviving rows
            // so wakes and upserts publish only for Runs no longer present.
            const survivors = new Set((await tx.automationRun.findMany({
                where: { accountId, id: { in: chunk.map((row) => row.id) } },
                select: { id: true },
            })).map((row) => row.id));
            for (const row of chunk) {
                if (!survivors.has(row.id)) deletedRows.push(row);
            }
        }
    }
    if (deletedRows.length === 0) return removed;

    const accountFollowAccountIds = [...new Set(
        deletedRows.flatMap((row) => row.accountFollows.map((follow) => follow.accountId)),
    )];
    const sessionFollowReceiverAccountIds = [...new Set(
        deletedRows.flatMap((row) => row.sessionFollowEdges.map((edge) => edge.destinationSession.accountId)),
    )];
    if (accountFollowAccountIds.length > 0 || sessionFollowReceiverAccountIds.length > 0) {
        await publishDeletedWorkflowRunsFollowWakesInTx(tx, {
            accountFollowAccountIds,
            sessionFollowReceiverAccountIds,
        });
    }

    const automationsById = new Map<string, NonNullable<AutomationRunDeletionRow['automation']>>();
    const standaloneEntityIds = new Set<string>();
    for (const row of deletedRows) {
        if (row.automationId === null) {
            standaloneEntityIds.add(`workflow-run:${row.id}`);
        } else if (row.automation !== null) {
            automationsById.set(row.automationId, row.automation);
        }
    }

    const sortedAutomationIds = [...automationsById.keys()].sort();
    if (sortedAutomationIds.length === 1) {
        const automationId = sortedAutomationIds[0]!;
        const automation = automationsById.get(automationId)!;
        const cursor = await markAccountChanged(tx, {
            accountId,
            kind: 'automation',
            entityId: automationId,
        });
        afterTx(tx, () => emitAutomationUpsert({
            accountId,
            automation,
            cursor: cursor.resolveCursor(),
        }));
    } else if (sortedAutomationIds.length > 1) {
        const publications = await markAccountProjectionChanges(
            tx,
            'automation',
            new Map(sortedAutomationIds.map((automationId) => [automationId, [accountId]])),
        );
        sortedAutomationIds.forEach((automationId, index) => {
            const automation = automationsById.get(automationId)!;
            const publication = publications[index]!;
            afterTx(tx, () => emitAutomationUpsert({
                accountId,
                automation,
                cursor: publication.resolveCursor(),
            }));
        });
    }

    const sortedStandaloneIds = [...standaloneEntityIds].sort();
    if (sortedStandaloneIds.length === 1) {
        await markAccountChanged(tx, {
            accountId,
            kind: 'account',
            entityId: sortedStandaloneIds[0]!,
        });
    } else if (sortedStandaloneIds.length > 1) {
        await markAccountProjectionChanges(
            tx,
            'account',
            new Map(sortedStandaloneIds.map((entityId) => [entityId, [accountId]])),
        );
    }

    return removed;
}

async function finalizeDeletedAutomationDefinitions(limit: number): Promise<void> {
    const candidates = await db.automation.findMany({
        where: {
            deletedAt: { not: null },
            runs: { none: {} },
        },
        orderBy: { deletedAt: 'asc' },
        take: limit,
        select: { accountId: true },
    });
    const limitsByAccount = new Map<string, number>();
    for (const candidate of candidates) {
        limitsByAccount.set(
            candidate.accountId,
            (limitsByAccount.get(candidate.accountId) ?? 0) + 1,
        );
    }
    for (const [accountId, accountLimit] of limitsByAccount) {
        // Each transaction owns exactly one Account-first transition fence.
        // Keeping the batch account-scoped avoids a cross-Account lock order.
        await inTx(async (tx) => {
            await finalizeDeletedAutomationsWithoutRetainedRunsTx({
                tx,
                accountId,
                limit: accountLimit,
            });
        });
    }
}

export function createAutomationRunRetentionRule(): RetentionRule {
    let dryRunOffset = 0;
    let dryRunReceiptOffset = 0;
    return {
        id: 'automationRuns',
        run: async (params) => {
            const limit = Math.max(1, Math.min(
                params.batchSize,
                params.maxDeletesPerRulePerRun,
                params.maxCandidatesPerRulePerRun ?? Number.MAX_SAFE_INTEGER,
            ));
            const receiptCandidatesWithLookahead = await db.automationWorkerClaimReceipt.findMany({
                where: { expiresAt: { lt: params.now } },
                orderBy: { id: 'asc' },
                take: limit + 1,
                ...(params.dryRun && dryRunReceiptOffset > 0
                    ? { skip: dryRunReceiptOffset }
                    : {}),
                select: { id: true },
            });
            const receiptCandidates = receiptCandidatesWithLookahead.slice(0, limit);
            if (params.dryRun) dryRunReceiptOffset += receiptCandidates.length;
            let receiptDeleted = 0;
            if (params.dryRun) {
                receiptDeleted = receiptCandidates.length;
            } else {
                const receiptIds = receiptCandidates.map((receipt) => receipt.id);
                for (const idChunk of portableQueryChunks({ values: receiptIds, bindingsPerValue: 1 })) {
                    receiptDeleted += (await db.automationWorkerClaimReceipt.deleteMany({
                        where: { id: { in: [...idChunk] } },
                    })).count;
                }
            }
            const runLimit = Math.max(0, limit - receiptDeleted);
            const candidatesWithLookahead = await db.automationRun.findMany({
                where: {
                    ...automationRunCustodyTerminalWhere(),
                    OR: [...automationRunAgeRetentionWhere(params.policy, params.now)],
                },
                select: automationRunRetentionCandidateSelect,
                orderBy: { id: 'asc' },
                take: runLimit + 1,
                ...(params.dryRun && dryRunOffset > 0 ? { skip: dryRunOffset } : {}),
            });
            const candidates = candidatesWithLookahead.slice(0, runLimit);
            if (params.dryRun) dryRunOffset += candidates.length;

            let deleted = receiptDeleted;
            const candidatesByAccount = new Map<string, AutomationRunRetentionCandidate[]>();
            for (const candidate of candidates) {
                const accountCandidates = candidatesByAccount.get(candidate.accountId) ?? [];
                accountCandidates.push(candidate);
                candidatesByAccount.set(candidate.accountId, accountCandidates);
            }
            for (const [accountId, accountCandidates] of candidatesByAccount) {
                if (params.shouldContinue && !params.shouldContinue()) break;
                deleted += await inTx(async tx => {
                    if (!params.dryRun) {
                        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
                        if (fence.status !== 'ready') return 0;
                    }
                    // Clear, exact Delete and retention share the immutable cause
                    // owner. Read live publishers once per Account batch, not per row.
                    const retainedRunIds = await readAutomationLiveCauseRunIdsTx(tx, accountId);
                    const eligibleCandidates: AutomationRunRetentionCandidate[] = [];
                    for (const candidate of accountCandidates) {
                        if (params.shouldContinue && !params.shouldContinue()) break;
                        if (retainedRunIds.has(candidate.id)
                            || !isAutomationRunEligibleForDeletion(candidate, params.policy, params.now)) continue;
                        eligibleCandidates.push(candidate);
                    }
                    if (params.dryRun) return eligibleCandidates.length;
                    return await deleteAutomationRunHistoriesInTx(
                        tx,
                        accountId,
                        eligibleCandidates,
                        params.policy,
                        params.now,
                        params.shouldContinue,
                    );
                }, { readOnly: params.dryRun });
            }

            // Deleting the last retained Run is what makes a soft-deleted
            // Automation removable. The parent has no age rule of its own:
            // it is already unreachable, and its Runs were the only thing
            // that kept the row alive.
            if (!params.dryRun && runLimit > 0) {
                await finalizeDeletedAutomationDefinitions(runLimit);
            }

            return {
                id: 'automationRuns',
                deleted,
                candidatesExamined: receiptCandidates.length + candidates.length,
                hasMore: receiptCandidatesWithLookahead.length > limit
                    || candidatesWithLookahead.length > runLimit,
            };
        },
    };
}

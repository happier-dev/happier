import type { Prisma } from '@prisma/client';

import { markAccountChanged, markAccountProjectionChanges } from '@/app/changes/markAccountChanged';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import {
    automationRunCustodyTerminalWhere,
    finalizeDeletedAutomationsWithoutRetainedRunsTx,
    readAutomationLiveCauseRunIdsTx,
} from '@/app/automations/automationCrudService';
import { emitAutomationUpsert } from '@/app/automations/automationChangePublisher';
import { resolveEffectiveRetentionDomains } from '@/app/retention/config/retentionPolicyState';
import type { RetentionPolicy } from '@/app/retention/config/retentionPolicyTypes';
import type { RetentionRule } from '@/app/retention/runtime/retentionRuleRegistry';
import { publishDeletedWorkflowRunsFollowWakesInTx } from '@/app/session/follow/changes';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { cleanupDeletedWorkflowRunFiles, deleteWorkflowRunsWithFilesInTx } from '@/app/workflows/workflowRunFileDeletion';
import { readFromSimpleCache, writeToSimpleCache } from '@/storage/cache/simpleCache';
import { db } from '@/storage/db';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { prismaRuntime } from '@/storage/prisma';
import { log } from '@/utils/logging/log';

const ACCOUNT_DEFAULT_AUTOMATION_RUN_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const AUTOMATION_RUN_RETENTION_CURSOR_KEY = 'server.retention.automation-runs.cursor.v1';

type ParsedAutomationRunRetentionCursor =
    | Readonly<{ ok: true; afterId: string | null }>
    | Readonly<{ ok: false; reason: 'invalid_json' | 'invalid_cursor' }>;

function parseAutomationRunRetentionCursor(value: string | null): ParsedAutomationRunRetentionCursor {
    if (value === null) return { ok: true, afterId: null };

    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch {
        return { ok: false, reason: 'invalid_json' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, reason: 'invalid_cursor' };
    }
    const candidate = parsed as Record<string, unknown>;
    if (candidate.v === 1 && candidate.afterId === null) {
        return { ok: true, afterId: null };
    }
    if (
        candidate.v !== 1
        || typeof candidate.afterId !== 'string'
        || candidate.afterId.length === 0
    ) {
        return { ok: false, reason: 'invalid_cursor' };
    }
    return { ok: true, afterId: candidate.afterId };
}

async function readAutomationRunRetentionCursor(): Promise<ParsedAutomationRunRetentionCursor> {
    return parseAutomationRunRetentionCursor(await readFromSimpleCache(AUTOMATION_RUN_RETENTION_CURSOR_KEY));
}

async function writeAutomationRunRetentionCursor(afterId: string | null): Promise<void> {
    await writeToSimpleCache(
        AUTOMATION_RUN_RETENTION_CURSOR_KEY,
        JSON.stringify({ v: 1, afterId }),
    );
}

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
    const domain = resolveEffectiveRetentionDomains(policy).automationRuns;
    return domain.mode === 'delete_older_than' ? domain.days : null;
}

function ageCutoff(now: Date, days: number): Date {
    return new Date(now.getTime() - days * DAY_MS);
}

function automationRunAgeRetentionWhere(
    policy: RetentionPolicy,
    now: Date,
): Prisma.AutomationRunWhereInput {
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
        // A receipt kept for its Team has no Account preference left. The Home's limit still applies.
        ageWhere.push({
            detachedOwnerCurrentness: { not: prismaRuntime.DbNull },
            finishedAt: { lt: ageCutoff(now, operatorDays) },
        });
    }
    // No rule reaches Runs younger than the shortest limit. Said outside the OR, it lets the
    // database start from old Runs instead of reading every finished one with its saved copy.
    return { finishedAt: { lt: ageCutoff(now, defaultDays) }, OR: ageWhere };
}

function isAutomationRunEligibleForDeletion(
    run: AutomationRunRetentionCandidate,
    policy: RetentionPolicy,
    now: Date,
): boolean {
    if (run.finishedAt === null) return false;
    const operatorDays = readOperatorAutomationRunRetentionDays(policy);
    const retentionDays = run.account === null
        ? operatorDays
        : run.account.automationRunRetention === 'thirtyDays'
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
): Promise<Readonly<{ deleted: number; interrupted: boolean }>> {
    const candidateIds = [...new Set(candidates.map((candidate) => candidate.id))];
    if (candidateIds.length === 0) return { deleted: 0, interrupted: false };

    let interrupted = false;
    const currentRows: AutomationRunDeletionRow[] = [];
    for (const idChunk of portableQueryChunks({ values: candidateIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        if (shouldContinue && !shouldContinue()) {
            interrupted = true;
            break;
        }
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
    if (interrupted || currentRows.length === 0) {
        return { deleted: 0, interrupted };
    }

    let removed = 0;
    const deletedRows: AutomationRunDeletionRow[] = [];
    const terminalWhere = automationRunCustodyTerminalWhere();
    for (const chunk of portableQueryChunks({ values: currentRows, bindingsPerValue: 2, fixedBindings: 16 })) {
        if (shouldContinue && !shouldContinue()) {
            interrupted = true;
            break;
        }
        const deleted = await deleteWorkflowRunsWithFilesInTx(tx, accountId, {
            accountId,
            ...terminalWhere,
            OR: chunk.map((row) => ({ id: row.id, revision: row.revision })),
        });
        if (deleted.uploads.length > 0) afterTx(tx, () => { void cleanupDeletedWorkflowRunFiles(deleted.uploads); });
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
    if (deletedRows.length === 0) return { deleted: removed, interrupted };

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

    // An erased owner has no change feed. The follow wakes above reach the remaining readers.
    if (deletedRows.every(row => row.account === null)) return { deleted: removed, interrupted };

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

    return { deleted: removed, interrupted };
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
    let cursorLoaded = false;
    let afterId: string | null = null;
    let finalizedStrandedParentsThisSweep = false;
    return {
        id: 'automationRuns',
        run: async (params) => {
            if (!params.dryRun && !cursorLoaded) {
                const parsedCursor = await readAutomationRunRetentionCursor();
                if (!parsedCursor.ok) {
                    // Fail closed for this rule without mutating the corrupt cache row,
                    // and isolate the failure so sibling retention and expiry rules still run.
                    log(
                        {
                            module: 'retention',
                            level: 'warn',
                            errorCode: 'automation_run_retention_cursor_invalid',
                            rule: 'automationRuns',
                            key: AUTOMATION_RUN_RETENTION_CURSOR_KEY,
                            reason: parsedCursor.reason,
                        },
                        'Automation run retention cursor is invalid; skipping rule',
                    );
                    return {
                        id: 'automationRuns',
                        deleted: 0,
                        candidatesExamined: 0,
                        hasMore: false,
                        scanUnavailable: true,
                    };
                }
                afterId = parsedCursor.afterId;
                cursorLoaded = true;
            }
            const limit = Math.max(1, Math.min(
                params.batchSize,
                params.maxDeletesPerRulePerRun,
                params.maxCandidatesPerRulePerRun ?? Number.MAX_SAFE_INTEGER,
            ));
            const candidatesWithLookahead = await db.automationRun.findMany({
                where: {
                    ...automationRunCustodyTerminalWhere(),
                    ...(afterId !== null ? { id: { gt: afterId } } : {}),
                    ...automationRunAgeRetentionWhere(params.policy, params.now),
                },
                select: automationRunRetentionCandidateSelect,
                orderBy: { id: 'asc' },
                take: limit + 1,
            });
            const candidates = candidatesWithLookahead.slice(0, limit);
            const hasMoreFromQuery = candidatesWithLookahead.length > limit;

            let deleted = 0;
            let interrupted = false;
            const completedCandidateIds = new Set<string>();
            const candidatesByAccount = new Map<string, AutomationRunRetentionCandidate[]>();
            for (const candidate of candidates) {
                const accountCandidates = candidatesByAccount.get(candidate.accountId) ?? [];
                accountCandidates.push(candidate);
                candidatesByAccount.set(candidate.accountId, accountCandidates);
            }
            for (const [accountId, accountCandidates] of candidatesByAccount) {
                if (params.shouldContinue && !params.shouldContinue()) {
                    interrupted = true;
                    break;
                }
                const accountResult = await inTx(async tx => {
                    if (!params.dryRun && accountCandidates.some(candidate => candidate.account !== null)) {
                        // Deleting tells the Accounts that follow a Run, so they are locked together with its owner.
                        await acquireWorkflowPublicationLocksInTx(tx, { accountId, runIds: accountCandidates.map(candidate => candidate.id),
                            includeWatchers: false, includeManagedWakes: false, includeLegacyPendingInputSessions: false, includeWorkflowRunRecipients: false });
                        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
                        if (fence.status !== 'ready') {
                            return {
                                deleted: 0,
                                completedIds: accountCandidates.map((candidate) => candidate.id),
                                interrupted: false,
                            };
                        }
                    }
                    // Clear, exact Delete and retention share the immutable cause
                    // owner. Read live publishers once per Account batch, not per row.
                    const retainedRunIds = await readAutomationLiveCauseRunIdsTx(tx, accountId);
                    const accountCompletedIds: string[] = [];
                    const eligibleCandidates: AutomationRunRetentionCandidate[] = [];
                    let accountInterrupted = false;
                    for (const candidate of accountCandidates) {
                        if (params.shouldContinue && !params.shouldContinue()) {
                            accountInterrupted = true;
                            break;
                        }
                        if (retainedRunIds.has(candidate.id)
                            || !isAutomationRunEligibleForDeletion(candidate, params.policy, params.now)) {
                            accountCompletedIds.push(candidate.id);
                            continue;
                        }
                        eligibleCandidates.push(candidate);
                    }
                    if (params.dryRun) {
                        for (const candidate of eligibleCandidates) {
                            accountCompletedIds.push(candidate.id);
                        }
                        return {
                            deleted: eligibleCandidates.length,
                            completedIds: accountCompletedIds,
                            interrupted: accountInterrupted,
                        };
                    }
                    if (accountInterrupted || eligibleCandidates.length === 0) {
                        return {
                            deleted: 0,
                            completedIds: accountCompletedIds,
                            interrupted: accountInterrupted,
                        };
                    }
                    const deleteResult = await deleteAutomationRunHistoriesInTx(
                        tx,
                        accountId,
                        eligibleCandidates,
                        params.policy,
                        params.now,
                        params.shouldContinue,
                    );
                    if (!deleteResult.interrupted) {
                        for (const candidate of eligibleCandidates) {
                            accountCompletedIds.push(candidate.id);
                        }
                    }
                    return {
                        deleted: deleteResult.deleted,
                        completedIds: accountCompletedIds,
                        interrupted: deleteResult.interrupted,
                    };
                }, { readOnly: params.dryRun });

                deleted += accountResult.deleted;
                for (const id of accountResult.completedIds) {
                    completedCandidateIds.add(id);
                }
                if (accountResult.interrupted) {
                    interrupted = true;
                    break;
                }
                if (params.shouldContinue && !params.shouldContinue()) {
                    interrupted = true;
                    break;
                }
            }

            // Advance the cursor only across the longest contiguous id-ordered prefix
            // of completed candidates so elapsed-time interruption preserves completed
            // work without ever skipping an unprocessed lower-id row.
            let contiguousProcessedCount = 0;
            while (
                contiguousProcessedCount < candidates.length
                && completedCandidateIds.has(candidates[contiguousProcessedCount]!.id)
            ) {
                contiguousProcessedCount += 1;
            }
            const allCandidatesProcessed = contiguousProcessedCount === candidates.length;
            const hasMore = hasMoreFromQuery || !allCandidatesProcessed;

            if (allCandidatesProcessed && !hasMoreFromQuery) {
                if (!params.dryRun && afterId !== null) {
                    await writeAutomationRunRetentionCursor(null);
                }
                afterId = null;
            } else if (contiguousProcessedCount > 0) {
                const nextAfterId = candidates[contiguousProcessedCount - 1]!.id;
                if (!params.dryRun) {
                    await writeAutomationRunRetentionCursor(nextAfterId);
                }
                afterId = nextAfterId;
            }

            // Deleting the last retained Run is what makes a soft-deleted
            // Automation removable. The parent has no age rule of its own:
            // it is already unreachable, and its Runs were the only thing
            // that kept the row alive. Finalize stranded 0-Run soft-deleted
            // Automations once on the first live batch (so budget-limited sweeps
            // never skip them), and again only when a later batch deletes Runs
            // belonging to a soft-deleted Automation.
            const hasSoftDeletedAutomationCandidate = candidates.some(
                (candidate) => candidate.automation?.deletedAt != null,
            );
            const canFinalize = !params.dryRun
                && !interrupted
                && !(params.shouldContinue && !params.shouldContinue());
            const shouldFinalize = canFinalize
                && (!finalizedStrandedParentsThisSweep || (deleted > 0 && hasSoftDeletedAutomationCandidate));
            if (shouldFinalize) {
                await finalizeDeletedAutomationDefinitions(limit);
                finalizedStrandedParentsThisSweep = true;
            }
            if (!hasMore) {
                finalizedStrandedParentsThisSweep = false;
            }

            return {
                id: 'automationRuns',
                deleted,
                candidatesExamined: completedCandidateIds.size,
                hasMore,
            };
        },
    };
}

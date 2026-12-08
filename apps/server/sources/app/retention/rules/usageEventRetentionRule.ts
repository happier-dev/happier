import { refreshTeamCredentialUsageCountersInTx } from '@/app/teams/credentials/teamCredentialUsageCounters';
import { resolveEffectiveRetentionDomains } from '@/app/retention/config/retentionPolicyState';
import type { RetentionRule } from '@/app/retention/runtime/retentionRuleRegistry';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { usageAccountingSubjectIdentity } from '@/app/usage/query/resolveScopedUsageContributions';
import { toScopedUsageEvidenceRow } from '@/app/usage/query/scopedUsageEventRow';
import { readUsageRetentionAffectedSinceMs, usageRetentionBoundaryScope } from '@/app/usage/usageRetentionBoundary';

const retentionRowSelect = {
    id: true, accountId: true, sessionId: true, teamCredentialResourceId: true, observedAt: true, createdAt: true,
    agentId: true, machineId: true, scope: true, isCumulative: true, metadata: true,
} as const;

function nativeBoundary(row: Parameters<typeof toScopedUsageEvidenceRow>[0] & { id: string; sessionId: string | null; machineId: string | null }) {
    const admitted = toScopedUsageEvidenceRow(row);
    const { accounting, subject } = admitted.accountingEvidence;
    if (accounting?.path !== 'native') return undefined;
    const identity = usageAccountingSubjectIdentity(admitted);
    if (identity[0] === 'unidentified') return undefined;
    const { status, nativeSessionId, nativeSessionKey, counterEpoch, inputIncludesCache, outputIncludesReasoning } = accounting;
    const { metadata } = admitted;
    const captureOrigin = metadata && typeof metadata === 'object' && 'captureOrigin' in metadata ? metadata.captureOrigin : undefined;
    return { subjectKey: JSON.stringify(identity),
        retentionAffectedSinceMs: readUsageRetentionAffectedSinceMs(admitted),
        ...(subject ? { accountingSubject: subject } : {}),
        ...(captureOrigin === 'native' ? { captureOrigin } : {}),
        usageAccounting: { path: accounting.path, status, nativeSessionId, nativeSessionKey,
            counterEpoch, inputIncludesCache, outputIncludesReasoning },
    };
}

function compareBoundaryRows(left: { observedAt: Date; createdAt: Date; id: string }, right: typeof left) {
    return left.observedAt.getTime() - right.observedAt.getTime() || left.createdAt.getTime() - right.createdAt.getTime()
        || left.id.localeCompare(right.id);
}

export function createUsageEventRetentionRule(): RetentionRule {
    let dryRunOffset = 0;
    const previewedSubjects = new Map<string, Set<string>>();
    return {
        id: 'usageEvents',
        run: async ({ policy, batchSize, dryRun, maxDeletesPerRulePerRun, maxCandidatesPerRulePerRun, now }) => {
            const domain = resolveEffectiveRetentionDomains(policy).usageEvents;
            if (domain.mode === 'keep_forever') return { id: 'usageEvents', deleted: 0 };
            const cutoff = new Date(now.getTime() - domain.days * 24 * 60 * 60 * 1000);
            const limit = Math.max(1, Math.min(batchSize, maxDeletesPerRulePerRun, maxCandidatesPerRulePerRun ?? batchSize));
            const candidates = await db.usageEvent.findMany({
                where: { observedAt: { lt: cutoff }, scope: { not: usageRetentionBoundaryScope } },
                orderBy: [{ observedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
                take: limit,
                ...(dryRun && dryRunOffset > 0 ? { skip: dryRunOffset } : null),
                select: { id: true, accountId: true },
            });
            if (dryRun) dryRunOffset += candidates.length;
            if (candidates.length === 0) return { id: 'usageEvents', deleted: 0,
                candidatesExamined: 0, hasMore: false };

            const byAccount = new Map<string, string[]>();
            for (const candidate of candidates) {
                const ids = byAccount.get(candidate.accountId) ?? [];
                ids.push(candidate.id);
                byAccount.set(candidate.accountId, ids);
            }
            let deleted = 0;
            for (const [accountId, ids] of byAccount) {
                const sweepAccount = async (tx: Tx) => {
                    const rows = await tx.usageEvent.findMany({
                        where: { accountId, id: { in: ids }, observedAt: { lt: cutoff }, scope: { not: usageRetentionBoundaryScope } },
                        select: retentionRowSelect,
                    });
                    const boundaries = new Map<string, { row: typeof rows[number]; metadata: NonNullable<ReturnType<typeof nativeBoundary>>;
                        affectedSinceMs: number | null }>();
                    const removed = new Map(rows.map(row => [row.id, row]));
                    for (const row of rows) {
                        if (row.teamCredentialResourceId) continue;
                        const metadata = nativeBoundary(row);
                        if (!metadata) continue;
                        const previous = boundaries.get(metadata.subjectKey);
                        const affectedSinceMs = Math.min(row.observedAt.getTime(), previous?.affectedSinceMs ?? Infinity);
                        if (!previous || compareBoundaryRows(previous.row, row) < 0) {
                            boundaries.set(metadata.subjectKey, { row, metadata, affectedSinceMs });
                        } else {
                            previous.affectedSinceMs = affectedSinceMs;
                        }
                    }
                    for (const keys of portableQueryChunks({ values: [...boundaries.keys()], bindingsPerValue: 2, fixedBindings: 2 })) {
                        const previousRows = await tx.usageEvent.findMany({ where: { accountId, scope: usageRetentionBoundaryScope,
                            OR: keys.map(key => ({ metadata: jsonPathEquals(['retentionSubject'], key) })) }, select: retentionRowSelect });
                        for (const previous of previousRows) {
                            const prior = nativeBoundary(previous);
                            if (!prior) continue;
                            const next = boundaries.get(prior.subjectKey);
                            if (!next) continue;
                            const priorStart = prior.retentionAffectedSinceMs;
                            next.affectedSinceMs = priorStart === null || next.affectedSinceMs === null
                                ? null : Math.min(priorStart, next.affectedSinceMs);
                            if (compareBoundaryRows(previous, next.row) < 0) {
                                removed.set(previous.id, previous);
                            } else {
                                boundaries.delete(prior.subjectKey);
                                if (!dryRun && priorStart !== next.affectedSinceMs) {
                                    const { subjectKey, ...retained } = prior;
                                    await tx.usageEvent.update({ where: { id: previous.id },
                                        data: { metadata: { ...retained, retentionSubject: subjectKey, retentionAffectedSinceMs: next.affectedSinceMs } } });
                                }
                            }
                        }
                    }
                    if (dryRun) {
                        const seen = previewedSubjects.get(accountId) ?? new Set<string>();
                        previewedSubjects.set(accountId, seen);
                        let newlyRetained = 0;
                        for (const key of boundaries.keys()) {
                            if (!seen.has(key)) newlyRetained++;
                            seen.add(key);
                        }
                        return removed.size - newlyRetained;
                    }
                    for (const { row, metadata, affectedSinceMs } of boundaries.values()) {
                        const { subjectKey, ...retained } = metadata;
                        await tx.usageEvent.update({ where: { id: row.id }, data: {
                            scope: usageRetentionBoundaryScope, externalKey: null, requestCount: 0, turnId: null, executionRunId: null,
                            contextUsedTokens: null, contextWindowTokens: null,
                            metadata: { ...retained, retentionSubject: subjectKey, retentionAffectedSinceMs: affectedSinceMs },
                        } });
                        removed.delete(row.id);
                    }
                    const deletedRows = [...removed.values()];
                    const result = await tx.usageEvent.deleteMany({
                        where: { accountId, id: { in: [...removed.keys()] }, observedAt: { lt: cutoff } },
                    });
                    if (result.count > 0) await refreshTeamCredentialUsageCountersInTx(tx, {
                        changedObservedAts: deletedRows.map(row => row.observedAt),
                        resourceIds: deletedRows.flatMap(row => row.teamCredentialResourceId ? [row.teamCredentialResourceId] : []),
                        sessionIds: deletedRows.flatMap(row => row.sessionId ? [row.sessionId] : []),
                    });
                    return result.count;
                };
                deleted += dryRun ? await inReadSnapshot(sweepAccount) : await inTx(sweepAccount, { transactionClass: 'usage-retention' });
            }
            return { id: 'usageEvents', deleted, candidatesExamined: candidates.length,
                hasMore: candidates.length === limit };
        },
    };
}

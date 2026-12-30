import { noteUsageWritten } from '@/app/usage/counted/noteUsageWritten';
import { usageCountEventIdentitySelect } from '@/app/usage/counted/usageCountedSubject';
import { nativeUsageCoverageKind } from '@/app/usage/nativeUsageSourceCoverage';
import { refreshTeamCredentialUsageCountersInTx } from '@/app/teams/credentials/teamCredentialUsageCounters';
import { resolveEffectiveRetentionDomains } from '@/app/retention/config/retentionPolicyState';
import type { RetentionRule } from '@/app/retention/runtime/retentionRuleRegistry';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';
import { usageAccountingSubjectIdentity } from '@/app/usage/query/resolveScopedUsageContributions';
import { toScopedUsageEvidenceRow } from '@/app/usage/query/scopedUsageEventRow';
import { USAGE_SUM_KEY_PREFIX } from '@/app/usage/usageSum';
import { readUsageRetentionAffectedSinceMs, usageRetentionBoundaryScope } from '@/app/usage/usageRetentionBoundary';

const retentionRowSelect = {
    ...usageCountEventIdentitySelect, accountId: true, observedAt: true, createdAt: true, scope: true, isCumulative: true,
} as const;

function retentionBoundary(row: Parameters<typeof toScopedUsageEvidenceRow>[0] & {
    id: string; sessionId: string | null; machineId: string | null; scope: string; isCumulative: boolean;
}) {
    const admitted = toScopedUsageEvidenceRow(row);
    const { subject, accounting: storedAccounting } = admitted.accountingEvidence;
    // Older Session cumulative readings have the runtime counter even without accounting metadata.
    const accounting: typeof storedAccounting = storedAccounting ?? (
        row.sessionId !== null && row.isCumulative && row.scope === 'session_cumulative'
            ? { path: 'runtime', status: 'unknown' } : null);
    if (accounting?.path !== 'native' && (accounting?.path !== 'runtime' || row.sessionId === null)) return undefined;
    const identity = usageAccountingSubjectIdentity(admitted);
    if (identity[0] === 'unidentified') return undefined;
    const { status, nativeSessionId, nativeSessionKey, counterEpoch, inputIncludesCache, outputIncludesReasoning } = accounting;
    const { metadata } = admitted;
    const captureOrigin = metadata && typeof metadata === 'object' && 'captureOrigin' in metadata ? metadata.captureOrigin : undefined;
    return { subjectKey: JSON.stringify(identity),
        retentionAffectedSinceMs: readUsageRetentionAffectedSinceMs(admitted),
        ...(subject ? { accountingSubject: subject } : {}),
        ...(captureOrigin === 'native' || captureOrigin === 'runtime' ? { captureOrigin } : {}),
        usageAccounting: { path: accounting.path, status, nativeSessionId, nativeSessionKey,
            counterEpoch, inputIncludesCache, outputIncludesReasoning },
    };
}

function compareBoundaryRows(left: { observedAt: Date; createdAt: Date; id: string }, right: typeof left) {
    return left.observedAt.getTime() - right.observedAt.getTime() || left.createdAt.getTime() - right.createdAt.getTime()
        || left.id.localeCompare(right.id);
}

function boundaryMetadata({ subjectKey, ...retained }: NonNullable<ReturnType<typeof retentionBoundary>>, affectedSinceMs: number | null) {
    return { ...retained, retentionSubject: subjectKey, retentionAffectedSinceMs: affectedSinceMs };
}

type BoundaryUpdate = {
    id: string;
    metadata: ReturnType<typeof boundaryMetadata>;
    previouslyTeamAttributed?: boolean;
};

async function writeBoundaries(tx: Tx, accountId: string, updates: readonly BoundaryUpdate[]) {
    if (updates.length === 0) return;
    const { sql, identifier: name, mysql } = storageSql();
    const sqlite = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite';
    const scope = name('scope');
    const clearOnPromotion = (column: string, value: 'NULL' | '0') =>
        sql.sql`${name(column)} = CASE WHEN ${scope} = ${usageRetentionBoundaryScope} THEN ${name(column)} ELSE ${sql.raw(value)} END`;
    // A sum is found through its externalKey. With that gone, its own key would refuse the sum of a second reading.
    const withoutSumKey = sql.sql`${name('idempotencyKey')} = CASE WHEN ${name('idempotencyKey')} LIKE ${sql.raw(`'${USAGE_SUM_KEY_PREFIX}%'`)}
        THEN NULL ELSE ${name('idempotencyKey')} END`;
    const now = new Date();
    const updatedAt = sqlite ? sql.sql`${now.getTime()}` : mysql ? sql.sql`${now}` : sql.sql`${now.toISOString()}::timestamp`;
    // Each row binds its id in CASE and IN and its compact metadata. Set scope
    // last so MySQL's left-to-right evaluation also sees pre-update scope.
    for (const chunk of portableQueryChunks({ values: updates, bindingsPerValue: 3, fixedBindings: 9 })) {
        const metadata = chunk.map(update => {
            const value = JSON.stringify(update.metadata);
            const json = sqlite ? sql.sql`json(${value})` : mysql ? sql.sql`JSON_EXTRACT(${value}, '$')` : sql.sql`${value}::jsonb`;
            return sql.sql`WHEN ${update.id} THEN ${json}`;
        });
        await tx.$executeRaw(sql.sql`
            UPDATE ${name('UsageEvent')}
            SET ${name('metadata')} = CASE ${name('id')} ${sql.join(metadata, ' ')} END,
                ${withoutSumKey}, ${clearOnPromotion('externalKey', 'NULL')}, ${clearOnPromotion('requestCount', '0')},
                ${clearOnPromotion('turnId', 'NULL')}, ${clearOnPromotion('executionRunId', 'NULL')},
                ${clearOnPromotion('contextUsedTokens', 'NULL')}, ${clearOnPromotion('contextWindowTokens', 'NULL')},
                ${name('teamCredentialResourceId')} = NULL, ${name('teamCredentialActorAccountId')} = NULL,
                ${name('teamCredentialExternalApiKeyId')} = NULL, ${name('teamCredentialSourceCredentialId')} = NULL,
                ${name('brokerMachineId')} = NULL, ${name('credentialDeliveryMode')} = NULL,
                ${name('updatedAt')} = ${updatedAt}, ${scope} = ${usageRetentionBoundaryScope}
            WHERE ${name('accountId')} = ${accountId} AND ${name('id')} IN (${sql.join(chunk.map(update => update.id))})
        `);
        const previouslyTeamAttributed = chunk.filter(update => update.previouslyTeamAttributed).map(update => update.id);
        if (previouslyTeamAttributed.length > 0) {
            await tx.usageEventTeamCredentialGroupAttribution.deleteMany({ where: { usageEventId: { in: previouslyTeamAttributed } } });
        }
    }
}

export function createUsageEventRetentionRule(): RetentionRule {
    let dryRunOffset = 0;
    let projectionDryRunOffset = 0;
    const previewedSubjects = new Map<string, Set<string>>();
    return {
        id: 'usageEvents',
        run: async ({ policy, batchSize, dryRun, maxDeletesPerRulePerRun, maxCandidatesPerRulePerRun, now }) => {
            const domain = resolveEffectiveRetentionDomains(policy).usageEvents;
            if (domain.mode === 'keep_forever') return { id: 'usageEvents', deleted: 0 };
            const cutoff = new Date(now.getTime() - domain.days * 24 * 60 * 60 * 1000);
            const cutoffMs = BigInt(cutoff.getTime());
            const limit = Math.max(1, Math.min(batchSize, maxDeletesPerRulePerRun, maxCandidatesPerRulePerRun ?? batchSize));
            const candidates = await db.usageEvent.findMany({
                where: { observedAt: { lt: cutoff }, scope: { not: usageRetentionBoundaryScope } },
                orderBy: [{ observedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
                take: limit,
                ...(dryRun && dryRunOffset > 0 ? { skip: dryRunOffset } : null),
                select: { id: true, accountId: true },
            });
            if (dryRun) dryRunOffset += candidates.length;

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
                    const boundaries = new Map<string, { row: typeof rows[number]; metadata: NonNullable<ReturnType<typeof retentionBoundary>>;
                        affectedSinceMs: number | null }>();
                    const updates: BoundaryUpdate[] = [];
                    const updatedRows = new Map<string, typeof rows[number]>();
                    const removed = new Map(rows.map(row => [row.id, row]));
                    for (const row of rows) {
                        if (row.teamCredentialResourceId && (!row.isCumulative || row.sessionId === null)) continue;
                        const metadata = retentionBoundary(row);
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
                            const prior = retentionBoundary(previous);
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
                                    updates.push({ id: previous.id, metadata: boundaryMetadata(prior, next.affectedSinceMs) });
                                    updatedRows.set(previous.id, previous);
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
                        updates.push({ id: row.id, metadata: boundaryMetadata(metadata, affectedSinceMs),
                            previouslyTeamAttributed: row.teamCredentialResourceId !== null });
                        updatedRows.set(row.id, row);
                        removed.delete(row.id);
                    }
                    await writeBoundaries(tx, accountId, updates);
                    const result = await tx.usageEvent.deleteMany({
                        where: { accountId, id: { in: [...removed.keys()] }, observedAt: { lt: cutoff } },
                    });
                    await noteUsageWritten(tx, accountId, [...removed.values(), ...updates.flatMap(({ id, metadata }) => {
                        const row = updatedRows.get(id)!;
                        return [row, { ...row, metadata, teamCredentialResourceId: null, teamCredentialActorAccountId: null,
                            teamCredentialExternalApiKeyId: null, teamCredentialSourceCredentialId: null }];
                    })]);
                    if (result.count > 0 || boundaries.size > 0) await refreshTeamCredentialUsageCountersInTx(tx, {
                        changedObservedAts: rows.map(row => row.observedAt),
                        resourceIds: rows.flatMap(row => row.teamCredentialResourceId ? [row.teamCredentialResourceId] : []),
                        sessionIds: rows.flatMap(row => row.sessionId ? [row.sessionId] : []),
                    });
                    return result.count;
                };
                deleted += dryRun ? await inReadSnapshot(sweepAccount) : await inTx(sweepAccount, { transactionClass: 'usage-retention' });
            }
            const remainingLimit = Math.max(0, limit - candidates.length);
            const expiredProjectionWhere = {
                kind: { not: nativeUsageCoverageKind },
                OR: [
                    { validUntilMs: { lte: cutoffMs } },
                    { validUntilMs: null, observedAtMs: { lt: cutoffMs } },
                ],
            };
            const projectionCandidates = remainingLimit > 0
                ? await db.usageAccountingProjection.findMany({
                    where: expiredProjectionWhere,
                    orderBy: [{ observedAtMs: 'asc' }, { recordKey: 'asc' }],
                    take: remainingLimit,
                    ...(dryRun && projectionDryRunOffset > 0 ? { skip: projectionDryRunOffset } : null),
                    select: { recordKey: true },
                })
                : [];
            if (dryRun) projectionDryRunOffset += projectionCandidates.length;
            let projectionsDeleted = 0;
            if (projectionCandidates.length > 0) {
                if (dryRun) {
                    projectionsDeleted = projectionCandidates.length;
                } else {
                    const keys = projectionCandidates.map(row => row.recordKey);
                    projectionsDeleted = await inTx(async tx => {
                        let count = 0;
                        for (const chunk of portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: 3 })) {
                            count += (await tx.usageAccountingProjection.deleteMany({
                                where: { ...expiredProjectionWhere, recordKey: { in: [...chunk] } },
                            })).count;
                        }
                        return count;
                    }, { transactionClass: 'usage-retention' });
                }
            }
            return {
                id: 'usageEvents',
                deleted: deleted + projectionsDeleted,
                candidatesExamined: candidates.length + projectionCandidates.length,
                hasMore: candidates.length === limit || (remainingLimit > 0 && projectionCandidates.length === remainingLimit),
            };
        },
    };
}

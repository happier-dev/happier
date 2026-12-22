import { prismaRuntime, type TransactionClient } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { ProviderAccountUsagePageProjectionDemandV1Schema, ProviderAccountUsagePageProjectionWriteV1Schema } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import type { z } from 'zod/mini';
import { type StoredProviderAccountUsagePageProjectionV1Schema,
    type ProviderAccountUsagePageProjectionCoverageV1Schema, type ProviderAccountUsagePageProjectionPrefixReadV1Schema } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { ProviderAccountUsagePayloadInvariantError } from './types';
import { readProviderAccountUsageRecordWithCurrentGuard, parseStoredProviderAccountUsagePageProjection, publishProviderAccountUsagePageProjectionIfCurrent, type CapturedProviderAccountUsageRecord } from './recordStorage';
import { isAccountScopedBlobCiphertextForKind } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { log } from '@/utils/logging/log';
import { projectHistoryCoverage, readProviderAccountUsageHistoryCoverage, sameProviderAccountUsageHistoryCoverage as sameCoverage,
    selectProviderAccountUsageHistoryCoverage, type HistoryCoverageRow } from './historyCoverage';
import { usageSqlName as name, usageSqlTimestamp as timestamp } from './storageSql';

type ProjectionStorage = Pick<TransactionClient, 'providerAccountUsageRecord' | 'providerAccountUsageHistory' | '$queryRaw'>;
type ProjectionWrite = z.infer<typeof ProviderAccountUsagePageProjectionWriteV1Schema>;
type StoredProjection = z.infer<typeof StoredProviderAccountUsagePageProjectionV1Schema>;
type ProjectionDemand = z.infer<typeof ProviderAccountUsagePageProjectionDemandV1Schema>;

function logMissingPageProjection(
    recordId: string,
    projection: ProjectionDemand | undefined,
    reason: 'absent' | 'range' | 'prefix',
): Readonly<{ projection: null; complete: false }> {
    // The HTTP null is deliberately unchanged. Record only the admission
    // branch: protected content and Account credentials never enter logs.
    log({ module: 'provider-account-usage', event: 'page_projection_read',
        recordId, range: projection?.range, reason });
    return { projection: null, complete: false };
}

export async function readProviderAccountUsagePageProjection(
    params: Readonly<{ accountId: string; recordId: string; projection?: ProjectionDemand;
        heldProjection?: z.infer<typeof ProviderAccountUsagePageProjectionCoverageV1Schema> }>,
    storage: ProjectionStorage,
    admitted?: Readonly<{ projection?: StoredProjection }>,
): Promise<{ projection: StoredProjection | null; complete: boolean; prefix?: z.infer<typeof ProviderAccountUsagePageProjectionPrefixReadV1Schema> }> {
    const missing = (reason: 'absent' | 'range' | 'prefix') => logMissingPageProjection(params.recordId, params.projection, reason);
    const projection = admitted ? admitted.projection : await readStoredPageProjection(params, storage);
    if (!projection) return missing('absent');
    if (projection.recordId !== params.recordId) throw new ProviderAccountUsagePayloadInvariantError('Invalid B page projection');
    // A document read validates its own stored range. A demand read additionally
    // checks coverage for the caller's range; both use this same prefix owner.
    const demand = params.projection ?? projection.demand;
    if (projection.demand.range.startAtMs > demand.range.startAtMs) return missing('range');
    // A changed prefix needs a full backfill. Appending only a tail would lose
    // a late/backdated accepted observation or retain a removed witness.
    if (!await hasAcceptedPrefix(params, projection, storage)) return missing('prefix');
    const frontier = projection.frontier;
    // The accepted prefix already proves the count through its frontier. Only
    // an observation after that frontier can make the requested range incomplete.
    // Bound the timestamp at the frontier as well as the tie-break predicate so
    // the existing record/time index can seek directly to the remaining tail.
    const tail = await storage.providerAccountUsageHistory.findFirst({ where: {
        accountId: params.accountId, recordId: params.recordId,
        observedAt: { gte: new Date(Math.max(projection.demand.range.startAtMs, frontier?.observedAtMs ?? projection.demand.range.startAtMs)),
            lt: new Date(Math.max(projection.demand.range.endAtMs, demand.range.endAtMs)) },
        ...(frontier ? { OR: [
            { observedAt: { gt: new Date(frontier.observedAtMs) } },
            { observedAt: new Date(frontier.observedAtMs), id: { gt: frontier.id } },
        ] } : {}),
    }, orderBy: [{ observedAt: 'asc' }, { id: 'asc' }], select: { id: true } });
    const complete = tail === null;
    const held = params.heldProjection;
    // Revalidate the caller's actual prefix, not merely the current writer's
    // frontier. Backdated/removed witnesses require the ordinary full read.
    const prefix = held && held.contentMode === projection.content.t
        && held.demand.range.startAtMs === projection.demand.range.startAtMs
        && held.observationCount <= projection.observationCount
        && (held.demand.range.endAtMs === projection.demand.range.endAtMs
            && sameCoverage(held, projection)
            || await hasAcceptedPrefix(params, held, storage))
        ? { held, complete: complete && held.observationCount === projection.observationCount,
            published: { demand: projection.demand, frontier: projection.frontier,
                observationCount: projection.observationCount, contentMode: projection.content.t } }
        : undefined;
    return { projection, complete, ...(prefix ? { prefix } : {}) };
}

export type ProviderAccountUsagePageProjectionBatchItem = Readonly<{
    recordId: string;
    projection?: ProjectionDemand;
    admittedProjection?: StoredProjection;
}>;

export type ProviderAccountUsagePageProjectionBatchResult = Readonly<{
    projection: StoredProjection | null;
    complete: boolean;
}>;

/** Batched sequential page-projection validation sharing prefix/tail ownership with scalar reads. */
export async function readProviderAccountUsagePageProjectionsBatch(
    params: Readonly<{
        accountId: string;
        queries: readonly ProviderAccountUsagePageProjectionBatchItem[];
    }>,
    storage: ProjectionStorage,
): Promise<PromiseSettledResult<ProviderAccountUsagePageProjectionBatchResult>[]> {
    if (!params.queries.length) return [];
    const results: Array<PromiseSettledResult<ProviderAccountUsagePageProjectionBatchResult> | undefined> =
        new Array(params.queries.length);

    type PrefixCandidate = Readonly<{
        index: number;
        recordId: string;
        requestedProjection?: ProjectionDemand;
        projection: StoredProjection;
        demand: ProjectionDemand;
        prefixCheckIdx: number;
    }>;
    type PrefixCheck = Readonly<{
        recordId: string;
        range: ProjectionDemand['range'];
        through?: NonNullable<StoredProjection['frontier']>;
    }>;

    const prefixCandidates: PrefixCandidate[] = [];
    const prefixCheckByKey = new Map<string, number>();
    const prefixChecks: PrefixCheck[] = [];

    for (let index = 0; index < params.queries.length; index += 1) {
        const query = params.queries[index]!;
        const projection = query.admittedProjection;
        if (!projection) {
            results[index] = { status: 'fulfilled', value: logMissingPageProjection(query.recordId, query.projection, 'absent') };
            continue;
        }
        if (projection.recordId !== query.recordId) {
            results[index] = { status: 'rejected', reason: new ProviderAccountUsagePayloadInvariantError('Invalid B page projection') };
            continue;
        }
        const demand = query.projection ?? projection.demand;
        if (projection.demand.range.startAtMs > demand.range.startAtMs) {
            results[index] = { status: 'fulfilled', value: logMissingPageProjection(query.recordId, query.projection, 'range') };
            continue;
        }
        const frontier = projection.frontier;
        const prefixKey = `${query.recordId}\0${projection.demand.range.startAtMs}\0${projection.demand.range.endAtMs}\0${frontier ? `${frontier.observedAtMs}:${frontier.id}` : ''}`;
        let prefixCheckIdx = prefixCheckByKey.get(prefixKey);
        if (prefixCheckIdx === undefined) {
            prefixCheckIdx = prefixChecks.length;
            prefixCheckByKey.set(prefixKey, prefixCheckIdx);
            prefixChecks.push({
                recordId: query.recordId,
                range: projection.demand.range,
                through: frontier ?? undefined,
            });
        }
        prefixCandidates.push({
            index,
            recordId: query.recordId,
            requestedProjection: query.projection,
            projection,
            demand,
            prefixCheckIdx,
        });
    }

    const prefixCoverageByCheckIdx = new Map<number, ReturnType<typeof projectHistoryCoverage>>();
    if (prefixChecks.length > 0) {
        for (const chunk of portableQueryChunks({
            values: prefixChecks.map((check, checkIdx) => ({ check, checkIdx })),
            bindingsPerValue: 8,
            compoundSelectsPerValue: 1,
        })) {
            const branches = chunk.map(({ check, checkIdx }) => prismaRuntime.sql`
                SELECT ${checkIdx} AS ${name('checkIndex')}, cov.*
                FROM (${selectProviderAccountUsageHistoryCoverage({
                    accountId: params.accountId,
                    recordId: check.recordId,
                    range: check.range,
                    through: check.through,
                })}) cov`);
            const rows = await storage.$queryRaw<Array<{ checkIndex: number | bigint } & HistoryCoverageRow>>(
                prismaRuntime.join(branches, ' UNION ALL '));
            for (const row of rows) {
                prefixCoverageByCheckIdx.set(Number(row.checkIndex), projectHistoryCoverage(row));
            }
        }
    }

    type TailCandidate = Readonly<{
        index: number;
        projection: StoredProjection;
        tailCheckIdx: number;
    }>;
    type TailCheck = Readonly<{
        recordId: string;
        lowerAtMs: number;
        upperAtMs: number;
        frontier: StoredProjection['frontier'];
    }>;

    const tailCandidates: TailCandidate[] = [];
    const tailCheckByKey = new Map<string, number>();
    const tailChecks: TailCheck[] = [];

    for (const candidate of prefixCandidates) {
        const coverage = prefixCoverageByCheckIdx.get(candidate.prefixCheckIdx) ?? projectHistoryCoverage(undefined);
        if (!sameCoverage(candidate.projection, coverage)) {
            results[candidate.index] = {
                status: 'fulfilled',
                value: logMissingPageProjection(candidate.recordId, candidate.requestedProjection, 'prefix'),
            };
            continue;
        }
        const frontier = candidate.projection.frontier;
        const lowerAtMs = Math.max(candidate.projection.demand.range.startAtMs, frontier?.observedAtMs ?? candidate.projection.demand.range.startAtMs);
        const upperAtMs = Math.max(candidate.projection.demand.range.endAtMs, candidate.demand.range.endAtMs);
        const tailKey = `${candidate.recordId}\0${lowerAtMs}\0${upperAtMs}\0${frontier ? `${frontier.observedAtMs}:${frontier.id}` : ''}`;
        let tailCheckIdx = tailCheckByKey.get(tailKey);
        if (tailCheckIdx === undefined) {
            tailCheckIdx = tailChecks.length;
            tailCheckByKey.set(tailKey, tailCheckIdx);
            tailChecks.push({
                recordId: candidate.recordId,
                lowerAtMs,
                upperAtMs,
                frontier,
            });
        }
        tailCandidates.push({
            index: candidate.index,
            projection: candidate.projection,
            tailCheckIdx,
        });
    }

    const hasTailCheckIndices = new Set<number>();
    if (tailChecks.length > 0) {
        const observed = name('observedAt');
        const id = name('id');
        for (const chunk of portableQueryChunks({
            values: tailChecks.map((check, checkIdx) => ({ check, checkIdx })),
            bindingsPerValue: 8,
            compoundSelectsPerValue: 1,
        })) {
            const branches = chunk.map(({ check, checkIdx }) => {
                const frontierCond = check.frontier
                    ? prismaRuntime.sql`AND (${observed} > ${timestamp(check.frontier.observedAtMs)} OR (${observed} = ${timestamp(check.frontier.observedAtMs)} AND ${id} > ${check.frontier.id}))`
                    : prismaRuntime.empty;
                return prismaRuntime.sql`
                    SELECT ${checkIdx} AS ${name('checkIndex')}
                    FROM (SELECT 1 AS ${name('present')} FROM ${name('ProviderAccountUsageHistory')}
                        WHERE ${name('accountId')} = ${params.accountId}
                            AND ${name('recordId')} = ${check.recordId}
                            AND ${observed} >= ${timestamp(check.lowerAtMs)}
                            AND ${observed} < ${timestamp(check.upperAtMs)}
                            ${frontierCond}
                        LIMIT 1) tail_row`;
            });
            const rows = await storage.$queryRaw<Array<{ checkIndex: number | bigint }>>(
                prismaRuntime.join(branches, ' UNION ALL '));
            for (const row of rows) {
                hasTailCheckIndices.add(Number(row.checkIndex));
            }
        }
    }

    for (const candidate of tailCandidates) {
        results[candidate.index] = {
            status: 'fulfilled',
            value: {
                projection: candidate.projection,
                complete: !hasTailCheckIndices.has(candidate.tailCheckIdx),
            },
        };
    }

    return results as PromiseSettledResult<ProviderAccountUsagePageProjectionBatchResult>[];
}

async function readStoredPageProjection(params: Readonly<{ accountId: string; recordId: string }>, storage: ProjectionStorage) {
    const row = await storage.providerAccountUsageRecord.findUnique({
        where: { accountId_recordId: { accountId: params.accountId, recordId: params.recordId } }, select: { metadata: true, pageProjection: true },
    });
    return row ? parseStoredProviderAccountUsagePageProjection(row) : undefined;
}

async function hasAcceptedPrefix(params: Readonly<{ accountId: string; recordId: string }>,
    value: Pick<ProjectionWrite, 'demand' | 'frontier' | 'observationCount'>, storage: ProjectionStorage) {
    const coverage = await readProviderAccountUsageHistoryCoverage({ ...params,
        range: value.demand.range, through: value.frontier ?? undefined }, storage);
    return sameCoverage(value, coverage);
}

/** Called only after qualified source/Account-mode admission, in that transaction. */
export async function writeProviderAccountUsagePageProjection(
    params: Readonly<{ accountId: string; value: ProjectionWrite }>,
    storage: ProjectionStorage,
    admitted?: CapturedProviderAccountUsageRecord,
): Promise<StoredProjection | null> {
    const { value } = params;
    // Capture the parent before its history. Any later accepted observation or
    // metadata writer changes this same full-content guard before we publish.
    const captured = admitted ?? await readProviderAccountUsageRecordWithCurrentGuard({ accountId: params.accountId, recordId: value.recordId }, storage);
    if (!captured) return null;
    const coverage = await readProviderAccountUsageHistoryCoverage({ accountId: params.accountId,
        recordId: value.recordId, range: value.demand.range }, storage);
    if (!sameCoverage(value, coverage)) return null;
    const publish = async (value: StoredProjection) => {
        const updated = await publishProviderAccountUsagePageProjectionIfCurrent({ accountId: params.accountId, recordId: value.recordId, value }, captured, storage);
        return updated ? value : null;
    };
    const reuse = (retained: StoredProjection) => captured.hasLegacyPageProjection ? publish(retained) : retained;
    const retained = captured.record.metadata?.pageProjection;
    if (retained && retained.encoding === value.encoding && retained.content.t === value.content.t
        && (retained.content.t === 'plain' || isAccountScopedBlobCiphertextForKind({
            kind: 'provider_account_usage_page_projection', ciphertext: retained.content.c }))) {
        if (retained.recordId !== value.recordId) throw new ProviderAccountUsagePayloadInvariantError('Invalid B page projection');
        // Accepted history determines the document. Ciphertext changes when
        // another client seals the same facts; it is not a material revision.
        const publishedRange = retained.demand.range;
        const requestedRange = value.demand.range;
        if (publishedRange.startAtMs === requestedRange.startAtMs && publishedRange.endAtMs <= requestedRange.endAtMs) {
            if (sameCoverage(retained, coverage) && (publishedRange.endAtMs === requestedRange.endAtMs
                || !retained.frontier || retained.frontier.observedAtMs < publishedRange.endAtMs)) return reuse(retained);
        } else {
            const existing = await readProviderAccountUsagePageProjection({ accountId: params.accountId,
                recordId: value.recordId, projection: value.demand }, storage, { projection: retained });
            if (existing.complete && existing.projection) return reuse(existing.projection);
        }
    }
    return publish(value);
}

import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';
import { isAccountScopedBlobCiphertextForKind } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { getDbProviderFromEnv, prismaRuntime, type TransactionClient } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readOwnedPendingResetWitnesses } from '@/app/session/pending/pendingResetCustody';
import { PROVIDER_ACCOUNT_USAGE_DAY_MS, StoredProviderAccountUsageDaySummaryV1Schema,
    PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_ENCODING, computeProviderAccountUsageDaySummaryBasisDigest, matchesProviderAccountUsageDaySummaryIdentityV1,
    type StoredProviderAccountUsageDaySummaryV1,
    type ProviderAccountUsageDaySummaryReadV1Schema, type ProviderAccountUsageDaySummaryResponseV1Schema,
    type ProviderAccountUsageDaySummaryWriteV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import type { z } from 'zod/mini';
import { hasConnectedServiceQuotaObservationTime } from '@happier-dev/protocol/connect/quotaObservationTime';
import { ProviderAccountUsagePayloadInvariantError } from './types';
import { projectHistoryCoverage, readProviderAccountUsageHistoryCoverage, sameProviderAccountUsageHistoryCoverage,
    selectProviderAccountUsageHistoryCoverage, type HistoryCoverageRow } from './historyCoverage';
import { clearProviderAccountUsagePageProjection, usageJsonTextSql } from './recordStorage';
import { readProviderAccountUsagePendingDays, readProviderAccountUsageLegacyPendingDays,
    clearProviderAccountUsagePendingDay, lockProviderAccountUsageCurrentRecord } from './daySummaryPendingStorage';
import { usageSqlName as name, usageSqlTimestamp as timestamp, usageSqlDayEnd as dayEnd,
    usageSummaryCoverageCount as coverageCount, usageObservedAtMs } from './storageSql';

type SummaryStorage = Pick<TransactionClient, 'providerAccountUsageDaySummary' | 'providerAccountUsageHistory' | '$queryRaw' | '$executeRaw'>;
type Read = z.infer<typeof ProviderAccountUsageDaySummaryReadV1Schema>;
type Write = z.infer<typeof ProviderAccountUsageDaySummaryWriteV1Schema>;
type Response = z.infer<typeof ProviderAccountUsageDaySummaryResponseV1Schema>;
export interface ProviderAccountUsageDayKey { accountId: string; recordId: string; dayStartAtMs: number }
export type ProviderAccountUsageDaySummaryBatchQueryInput = Readonly<{ indexedPendingDays?: readonly number[] | null }> & Read;

function atMs(value: Date | number | bigint): number { return value instanceof Date ? value.getTime() : Number(value); }

function parsePayload(payload: unknown): StoredProviderAccountUsageDaySummaryV1 {
    const parsed = StoredProviderAccountUsageDaySummaryV1Schema.safeParse(payload);
    if (!parsed.success) throw new ProviderAccountUsagePayloadInvariantError('Invalid provider usage day summary');
    return parsed.data;
}

function parseRawPayload(payload: unknown): StoredProviderAccountUsageDaySummaryV1 {
    let decoded = payload;
    if (typeof decoded === 'string') {
        try { decoded = JSON.parse(decoded); }
        catch { throw new ProviderAccountUsagePayloadInvariantError('Invalid provider usage day summary'); }
    }
    return parsePayload(decoded);
}

function dayWhere(key: ProviderAccountUsageDayKey) {
    return { accountId: key.accountId, recordId: key.recordId,
        observedAt: { gte: new Date(key.dayStartAtMs), lt: new Date(key.dayStartAtMs + PROVIDER_ACCOUNT_USAGE_DAY_MS) } };
}

/** Select only missing day intervals across one or more records; completed detail is never grouped again. */
async function readMissingCoverageBatch(params: Readonly<{ accountId: string;
    intervals: readonly Readonly<{ recordId: string; startAtMs: number; endAtMs: number }>[] }>, storage: SummaryStorage) {
    const coverageByRecordDay = new Map<string, StoredProviderAccountUsageDaySummaryV1['coverage']>();
    // Each pending UTC day seeks its own range.
    for (const chunk of portableQueryChunks({ values: params.intervals, bindingsPerValue: 5, compoundSelectsPerValue: 1 })) {
        const days = chunk.map(entry => prismaRuntime.sql`
            SELECT ${entry.startAtMs} AS ${name('dayStartAtMs')}, day_coverage.*
            FROM (${selectProviderAccountUsageHistoryCoverage({
                accountId: params.accountId,
                recordId: entry.recordId,
                range: { startAtMs: entry.startAtMs, endAtMs: entry.endAtMs },
            })}) day_coverage`);
        const grouped = await storage.$queryRaw<Array<{ dayStartAtMs: number | bigint } & HistoryCoverageRow>>(
            prismaRuntime.join(days, ' UNION ALL '));
        for (const row of grouped) {
            coverageByRecordDay.set(`${row.recordId}\0${Number(row.dayStartAtMs)}`, projectHistoryCoverage(row));
        }
    }
    return coverageByRecordDay;
}

/** Select legacy proofs/encodings by key across one or more queries, without loading completed ciphertext bodies. */
async function readLegacySummaryDaysBatch(params: Readonly<{
    accountId: string;
    entries: readonly Readonly<{
        key: string;
        recordId: string;
        range?: Readonly<{ startAtMs: number; endAtMs: number }>;
        requireClockBounds: boolean;
        requireCompact: boolean;
    }>[];
}>, storage: SummaryStorage) {
    const result = new Map<string, number[]>();
    if (!params.entries.length) return result;
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const payload = name('payload');
    const version = provider === 'sqlite' ? prismaRuntime.sql`CAST(json_extract(${payload}, '$.clockBoundsVersion') AS TEXT)`
        : provider === 'mysql' ? prismaRuntime.sql`JSON_UNQUOTE(JSON_EXTRACT(${payload}, '$.clockBoundsVersion'))`
            : prismaRuntime.sql`${payload} ->> 'clockBoundsVersion'`;
    const encoding = provider === 'sqlite' ? prismaRuntime.sql`json_extract(${payload}, '$.encoding')`
        : provider === 'mysql' ? prismaRuntime.sql`JSON_UNQUOTE(JSON_EXTRACT(${payload}, '$.encoding'))`
            : prismaRuntime.sql`${payload} ->> 'encoding'`;
    for (const chunk of portableQueryChunks({ values: params.entries, bindingsPerValue: 6, compoundSelectsPerValue: 1 })) {
        const branches = chunk.map((entry, idx) => {
            const conditions = [
                ...(entry.requireClockBounds ? [prismaRuntime.sql`COALESCE(${version}, '') <> '1'`] : []),
                ...(entry.requireCompact ? [prismaRuntime.sql`COALESCE(${encoding}, '') <> ${PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_ENCODING}`] : []),
            ];
            const range = entry.range
                ? prismaRuntime.sql`AND ${name('dayStartAt')} >= ${timestamp(entry.range.startAtMs)} AND ${name('dayStartAt')} < ${timestamp(entry.range.endAtMs)}`
                : prismaRuntime.empty;
            return prismaRuntime.sql`
                SELECT ${idx} AS ${name('entryIndex')}, ${name('dayStartAt')}
                FROM ${name('ProviderAccountUsageDaySummary')}
                WHERE ${name('accountId')} = ${params.accountId} AND ${name('recordId')} = ${entry.recordId}
                    ${range} AND (${prismaRuntime.join(conditions, ' OR ')})`;
        });
        const rows = await storage.$queryRaw<Array<{ entryIndex: number | bigint; dayStartAt: Date | number | bigint }>>(
            prismaRuntime.join(branches, ' UNION ALL '));
        for (const row of rows) {
            const entry = chunk[Number(row.entryIndex)]!;
            let days = result.get(entry.key);
            if (!days) {
                days = [];
                result.set(entry.key, days);
            }
            days.push(atMs(row.dayStartAt));
        }
    }
    for (const days of result.values()) days.sort((left, right) => left - right);
    return result;
}

/** Coverage readers retain stored prefixes and expose pending work; producers load only missing bodies and predecessors. */
export async function readProviderAccountUsageDaySummaries(params: Readonly<{ accountId: string; indexedPendingDays?: readonly number[] | null }> & Read,
    storage: SummaryStorage): Promise<Response> {
    const { accountId, ...query } = params;
    const [result] = await readProviderAccountUsageDaySummariesBatch({ accountId, queries: [query] }, storage);
    if (result!.status === 'rejected') throw result!.reason;
    return result!.value;
}

/** Batched sequential day-summary reader shared by scalar and multi-query routes. */
export async function readProviderAccountUsageDaySummariesBatch(
    params: Readonly<{ accountId: string; queries: readonly ProviderAccountUsageDaySummaryBatchQueryInput[] }>,
    storage: SummaryStorage,
): Promise<PromiseSettledResult<Response>[]> {
    if (!params.queries.length) return [];

    type DayRange = Readonly<{ startAtMs: number; endAtMs: number }>;
    type Slot = {
        query: ProviderAccountUsageDaySummaryBatchQueryInput;
        range?: DayRange;
        indexedPending?: readonly number[] | null;
        pending: number[];
        legacyKey?: string;
        legacy: number[];
        unreadAtMs?: number;
        intervals: Array<DayRange>;
        missingDays: Response['missingDays'];
        settled?: PromiseSettledResult<Response>;
    };

    const slots: Slot[] = params.queries.map(query => ({
        query,
        range: query.range ? {
            startAtMs: Math.floor(query.range.startAtMs / PROVIDER_ACCOUNT_USAGE_DAY_MS) * PROVIDER_ACCOUNT_USAGE_DAY_MS,
            endAtMs: Math.ceil(query.range.endAtMs / PROVIDER_ACCOUNT_USAGE_DAY_MS) * PROVIDER_ACCOUNT_USAGE_DAY_MS,
        } : undefined,
        pending: [],
        legacy: [],
        intervals: [],
        missingDays: [],
    }));

    const pendingLeafByRecordId = new Map<string, number[] | undefined>();
    const legacyPendingByKey = new Map<string, number[]>();
    const legacyRequestsByKey = new Map<string, Readonly<{
        key: string;
        recordId: string;
        range?: DayRange;
        requireClockBounds: boolean;
        requireCompact: boolean;
    }>>();

    for (const slot of slots) {
        const { query, range } = slot;
        if (!query.includeMissingDays && !query.includeCoverage) continue;
        try {
            let indexedPending: readonly number[] | null | undefined = query.indexedPendingDays;
            if (indexedPending === undefined) {
                if (pendingLeafByRecordId.has(query.recordId)) {
                    indexedPending = pendingLeafByRecordId.get(query.recordId);
                } else {
                    const loaded = await readProviderAccountUsagePendingDays({ accountId: params.accountId, recordId: query.recordId }, storage);
                    pendingLeafByRecordId.set(query.recordId, loaded);
                    indexedPending = loaded;
                }
            }
            slot.indexedPending = indexedPending ?? null;
            const rangeStartAtMs = range?.startAtMs ?? 0;
            const unreadAtMs = query.includeMissingDays && !hasConnectedServiceQuotaObservationTime(rangeStartAtMs)
                ? rangeStartAtMs : undefined;
            slot.unreadAtMs = unreadAtMs;
            if (indexedPending != null) {
                slot.pending = [...indexedPending];
            } else {
                const legacyPendingKey = `${query.recordId}\0${range ? `${range.startAtMs}:${range.endAtMs}` : '*'}\0${unreadAtMs ?? ''}`;
                let loaded = legacyPendingByKey.get(legacyPendingKey);
                if (!loaded) {
                    loaded = await readProviderAccountUsageLegacyPendingDays({
                        accountId: params.accountId,
                        recordId: query.recordId,
                        range,
                        observedAfterAtMs: unreadAtMs,
                    }, storage);
                    legacyPendingByKey.set(legacyPendingKey, loaded);
                }
                slot.pending = loaded;
            }
            if (query.includeMissingDays && (query.requireClockBounds || query.requireCompact)) {
                const requireClockBounds = Boolean(query.requireClockBounds);
                const requireCompact = Boolean(query.requireCompact);
                const legacyKey = `${query.recordId}\0${range ? `${range.startAtMs}:${range.endAtMs}` : '*'}\0${requireClockBounds ? 1 : 0}\0${requireCompact ? 1 : 0}`;
                slot.legacyKey = legacyKey;
                if (!legacyRequestsByKey.has(legacyKey)) {
                    legacyRequestsByKey.set(legacyKey, {
                        key: legacyKey,
                        recordId: query.recordId,
                        range,
                        requireClockBounds,
                        requireCompact,
                    });
                }
            }
        } catch (error) {
            slot.settled = { status: 'rejected', reason: error };
        }
    }

    const legacyByKey = legacyRequestsByKey.size > 0
        ? await readLegacySummaryDaysBatch({ accountId: params.accountId, entries: [...legacyRequestsByKey.values()] }, storage)
        : new Map<string, number[]>();

    const unreadFrontierByKey = new Map<string, boolean>();
    const uniqueIntervals = new Map<string, Readonly<{ recordId: string; startAtMs: number; endAtMs: number }>>();

    for (const slot of slots) {
        if (slot.settled) continue;
        const { query, range } = slot;
        if (!query.includeMissingDays && !query.includeCoverage) continue;
        let legacy = slot.legacyKey ? [...(legacyByKey.get(slot.legacyKey) ?? [])] : [];
        const days = legacy.length ? [...new Set([...slot.pending, ...legacy])] : slot.pending;
        let intervals = days.filter(day => !range || day >= range.startAtMs && day < range.endAtMs)
            .map(day => ({ startAtMs: day, endAtMs: day + PROVIDER_ACCOUNT_USAGE_DAY_MS }));
        const legacyUnreadDay = slot.unreadAtMs !== undefined && legacy.includes(slot.unreadAtMs);
        const unreadDay = slot.unreadAtMs !== undefined && (slot.indexedPending || legacyUnreadDay)
            ? intervals.find(day => day.startAtMs === slot.unreadAtMs) : undefined;
        if (unreadDay) {
            const unreadKey = `${query.recordId}\0${legacyUnreadDay ? 1 : 0}\0${unreadDay.startAtMs}`;
            let keepDay = unreadFrontierByKey.get(unreadKey);
            if (keepDay === undefined) {
                const observed = name('observedAt');
                // Legacy rewrites can have no exact rows left. Their bounded frontier
                // seek distinguishes compacted detail from a cohort of unread rows.
                const lowerBound = legacyUnreadDay
                    ? prismaRuntime.sql`${observed} >= ${timestamp(unreadDay.startAtMs)}`
                    : prismaRuntime.sql`${observed} > ${timestamp(unreadDay.startAtMs)}`;
                const [frontier] = await storage.$queryRaw<Array<{ observedAtMs: number | bigint }>>(prismaRuntime.sql`
                    SELECT ${usageObservedAtMs(observed)} AS ${name('observedAtMs')} FROM ${name('ProviderAccountUsageHistory')}
                    WHERE ${name('accountId')} = ${params.accountId} AND ${name('recordId')} = ${query.recordId}
                        AND ${lowerBound} AND ${observed} < ${timestamp(unreadDay.endAtMs)}
                    ORDER BY ${observed} DESC LIMIT 1`);
                keepDay = frontier ? hasConnectedServiceQuotaObservationTime(Number(frontier.observedAtMs)) : legacyUnreadDay;
                unreadFrontierByKey.set(unreadKey, keepDay);
            }
            if (!keepDay) {
                intervals = intervals.filter(day => day !== unreadDay);
                legacy = legacy.filter(day => day !== unreadDay.startAtMs);
            }
        }
        slot.intervals = intervals;
        slot.legacy = legacy;
        for (const interval of intervals) {
            const intervalKey = `${query.recordId}\0${interval.startAtMs}`;
            if (!uniqueIntervals.has(intervalKey)) {
                uniqueIntervals.set(intervalKey, { recordId: query.recordId, startAtMs: interval.startAtMs, endAtMs: interval.endAtMs });
            }
        }
    }

    const coverageByRecordDay = uniqueIntervals.size > 0
        ? await readMissingCoverageBatch({ accountId: params.accountId, intervals: [...uniqueIntervals.values()] }, storage)
        : new Map<string, StoredProviderAccountUsageDaySummaryV1['coverage']>();

    for (const slot of slots) {
        if (slot.settled) continue;
        const { query } = slot;
        if (!query.includeMissingDays && !query.includeCoverage) continue;
        const missingDays: Response['missingDays'] = [];
        for (const interval of slot.intervals) {
            const coverage = coverageByRecordDay.get(`${query.recordId}\0${interval.startAtMs}`);
            if (coverage) missingDays.push({ dayStartAtMs: interval.startAtMs, coverage });
        }
        missingDays.sort((left, right) => left.dayStartAtMs - right.dayStartAtMs);
        if (slot.legacy.length) {
            const retainedDays = new Set(missingDays.map(day => day.dayStartAtMs));
            missingDays.push(...slot.legacy.filter(day => !retainedDays.has(day)).map(dayStartAtMs => ({
                dayStartAtMs, coverage: { observationCount: 0, frontier: null },
            })));
            missingDays.sort((left, right) => left.dayStartAtMs - right.dayStartAtMs);
            if (query.requireCompact) {
                const pendingDays = new Set(slot.pending);
                for (const day of missingDays) if (!pendingDays.has(day.dayStartAtMs)) day.rewriteOnly = true;
            }
        }
        slot.missingDays = missingDays;
    }

    type StoredRawBody = Readonly<{ raw: unknown; fromRawSql: boolean }>;
    const parsedBodies = new Map<string, StoredProviderAccountUsageDaySummaryV1>();
    const decodeBody = (key: string, entry: StoredRawBody): StoredProviderAccountUsageDaySummaryV1 => {
        const cached = parsedBodies.get(key);
        if (cached) return cached;
        const parsed = entry.fromRawSql ? parseRawPayload(entry.raw) : parsePayload(entry.raw);
        parsedBodies.set(key, parsed);
        return parsed;
    };

    const coverageSlots = slots.filter(slot => !slot.settled && !slot.query.includeMissingDays);
    if (coverageSlots.length > 0) {
        const unboundedRecordIds = new Set<string>();
        for (const slot of coverageSlots) {
            if (!slot.range) unboundedRecordIds.add(slot.query.recordId);
        }
        const coverageEntriesByKey = new Map<string, Readonly<{ recordId: string; range?: DayRange }>>();
        const distinctRangeKeys = new Set<string>();
        for (const slot of coverageSlots) {
            const effectiveRange = unboundedRecordIds.has(slot.query.recordId) ? undefined : slot.range;
            const rangeKey = effectiveRange ? `${effectiveRange.startAtMs}:${effectiveRange.endAtMs}` : '*';
            const entryKey = `${slot.query.recordId}\0${rangeKey}`;
            if (!coverageEntriesByKey.has(entryKey)) {
                coverageEntriesByKey.set(entryKey, { recordId: slot.query.recordId, range: effectiveRange });
                distinctRangeKeys.add(rangeKey);
            }
        }
        const rawByRecordId = new Map<string, Map<number, StoredRawBody>>();
        const recordRaw = (recordId: string, dayStartAtMs: number, entry: StoredRawBody) => {
            let byDay = rawByRecordId.get(recordId);
            if (!byDay) {
                byDay = new Map<number, StoredRawBody>();
                rawByRecordId.set(recordId, byDay);
            }
            byDay.set(dayStartAtMs, entry);
        };
        const entries = [...coverageEntriesByKey.values()];
        if (distinctRangeKeys.size === 1) {
            const commonRange = entries[0]!.range;
            const uniqueRecordIds = [...new Set(entries.map(entry => entry.recordId))];
            for (const chunk of portableQueryChunks({ values: uniqueRecordIds, bindingsPerValue: 1, fixedBindings: commonRange ? 3 : 1 })) {
                const rows = await storage.providerAccountUsageDaySummary.findMany({
                    where: {
                        accountId: params.accountId,
                        recordId: chunk.length === 1 ? chunk[0]! : { in: [...chunk] },
                        ...(commonRange ? { dayStartAt: { gte: new Date(commonRange.startAtMs), lt: new Date(commonRange.endAtMs) } } : {}),
                    },
                    orderBy: chunk.length === 1 ? [{ dayStartAt: 'asc' }] : [{ recordId: 'asc' }, { dayStartAt: 'asc' }],
                    select: { recordId: true, dayStartAt: true, payload: true },
                });
                for (const row of rows) recordRaw(row.recordId, row.dayStartAt.getTime(), { raw: row.payload, fromRawSql: false });
            }
        } else {
            for (const chunk of portableQueryChunks({ values: entries, bindingsPerValue: 4, compoundSelectsPerValue: 1 })) {
                const branches = chunk.map(entry => prismaRuntime.sql`
                    SELECT ${name('recordId')}, ${name('dayStartAt')}, ${usageJsonTextSql(name('payload'))} AS ${name('payload')}
                    FROM ${name('ProviderAccountUsageDaySummary')}
                    WHERE ${name('accountId')} = ${params.accountId} AND ${name('recordId')} = ${entry.recordId}
                        ${entry.range ? prismaRuntime.sql`AND ${name('dayStartAt')} >= ${timestamp(entry.range.startAtMs)} AND ${name('dayStartAt')} < ${timestamp(entry.range.endAtMs)}` : prismaRuntime.empty}`);
                const rows = await storage.$queryRaw<Array<{ recordId: string; dayStartAt: Date | number | bigint; payload: unknown }>>(
                    prismaRuntime.join(branches, ' UNION ALL '));
                for (const row of rows) recordRaw(row.recordId, atMs(row.dayStartAt), { raw: row.payload, fromRawSql: true });
            }
        }
        for (const slot of coverageSlots) {
            try {
                const byDay = rawByRecordId.get(slot.query.recordId);
                const matchedDays = byDay
                    ? [...byDay.entries()]
                        .filter(([dayStartAtMs]) => !slot.range || (dayStartAtMs >= slot.range.startAtMs && dayStartAtMs < slot.range.endAtMs))
                        .sort((left, right) => left[0] - right[0])
                    : [];
                const summaries = matchedDays.map(([dayStartAtMs, entry]) => ({
                    dayStartAtMs,
                    payload: decodeBody(`${slot.query.recordId}\0${dayStartAtMs}`, entry),
                }));
                slot.settled = { status: 'fulfilled', value: { summaries, missingDays: slot.missingDays } };
            } catch (error) {
                slot.settled = { status: 'rejected', reason: error };
            }
        }
    }

    const maintenanceSlots = slots.filter(slot => !slot.settled && slot.query.includeMissingDays);
    if (maintenanceSlots.length > 0) {
        const uniqueMissingPairs = new Map<string, Readonly<{ recordId: string; dayStartAtMs: number }>>();
        for (const slot of maintenanceSlots) {
            for (const day of slot.missingDays) {
                const key = `${slot.query.recordId}\0${day.dayStartAtMs}`;
                if (!uniqueMissingPairs.has(key)) {
                    uniqueMissingPairs.set(key, { recordId: slot.query.recordId, dayStartAtMs: day.dayStartAtMs });
                }
            }
        }
        const requiredPairs = new Map<string, Readonly<{ recordId: string; dayStartAtMs: number }>>();
        const predecessors = new Map<string, number>();
        // One set-based lookup seeks the predecessor for each actual missing day;
        // no completed historical key range is enumerated on normal writes.
        for (const chunk of portableQueryChunks({ values: [...uniqueMissingPairs.values()], bindingsPerValue: 4, compoundSelectsPerValue: 1 })) {
            const branches = chunk.map((pair, idx) => prismaRuntime.sql`
                SELECT ${idx} AS ${name('pairIndex')},
                    (SELECT MAX(s.${name('dayStartAt')}) FROM ${name('ProviderAccountUsageDaySummary')} s
                        WHERE s.${name('accountId')} = ${params.accountId} AND s.${name('recordId')} = ${pair.recordId}
                            AND s.${name('dayStartAt')} < ${timestamp(pair.dayStartAtMs)}) AS ${name('precedingDayStartAt')}`);
            const rows = await storage.$queryRaw<Array<{ pairIndex: number | bigint; precedingDayStartAt: Date | number | bigint | null }>>(
                prismaRuntime.join(branches, ' UNION ALL '));
            for (const row of rows) {
                const pair = chunk[Number(row.pairIndex)]!;
                const key = `${pair.recordId}\0${pair.dayStartAtMs}`;
                requiredPairs.set(key, pair);
                if (row.precedingDayStartAt !== null) {
                    const preceding = atMs(row.precedingDayStartAt);
                    predecessors.set(key, preceding);
                    requiredPairs.set(`${pair.recordId}\0${preceding}`, { recordId: pair.recordId, dayStartAtMs: preceding });
                }
            }
        }
        const rawBodiesByKey = new Map<string, StoredRawBody>();
        if (requiredPairs.size > 0) {
            const pairs = [...requiredPairs.values()];
            const uniqueRequiredRecordIds = new Set(pairs.map(pair => pair.recordId));
            if (uniqueRequiredRecordIds.size === 1) {
                const singleRecordId = pairs[0]!.recordId;
                for (const chunk of portableQueryChunks({ values: pairs.map(pair => pair.dayStartAtMs), bindingsPerValue: 1, fixedBindings: 2 })) {
                    const rows = await storage.providerAccountUsageDaySummary.findMany({
                        where: { accountId: params.accountId, recordId: singleRecordId, dayStartAt: { in: chunk.map(day => new Date(day)) } },
                        select: { dayStartAt: true, payload: true },
                    });
                    for (const row of rows) {
                        rawBodiesByKey.set(`${singleRecordId}\0${row.dayStartAt.getTime()}`, { raw: row.payload, fromRawSql: false });
                    }
                }
            } else {
                for (const chunk of portableQueryChunks({ values: pairs, bindingsPerValue: 3, compoundSelectsPerValue: 1 })) {
                    const branches = chunk.map(pair => prismaRuntime.sql`
                        SELECT ${name('recordId')}, ${name('dayStartAt')}, ${usageJsonTextSql(name('payload'))} AS ${name('payload')}
                        FROM ${name('ProviderAccountUsageDaySummary')}
                        WHERE ${name('accountId')} = ${params.accountId} AND ${name('recordId')} = ${pair.recordId}
                            AND ${name('dayStartAt')} = ${timestamp(pair.dayStartAtMs)}`);
                    const rows = await storage.$queryRaw<Array<{ recordId: string; dayStartAt: Date | number | bigint; payload: unknown }>>(
                        prismaRuntime.join(branches, ' UNION ALL '));
                    for (const row of rows) {
                        rawBodiesByKey.set(`${row.recordId}\0${atMs(row.dayStartAt)}`, { raw: row.payload, fromRawSql: true });
                    }
                }
            }
        }
        for (const slot of maintenanceSlots) {
            try {
                const summaries: Response['summaries'] = [];
                for (const day of slot.missingDays) {
                    const key = `${slot.query.recordId}\0${day.dayStartAtMs}`;
                    const entry = rawBodiesByKey.get(key);
                    if (entry) summaries.push({ dayStartAtMs: day.dayStartAtMs, payload: decodeBody(key, entry) });
                }
                const missingDays = slot.missingDays.map(day => {
                    const key = `${slot.query.recordId}\0${day.dayStartAtMs}`;
                    const preceding = predecessors.get(key);
                    const precedingKey = preceding === undefined ? undefined : `${slot.query.recordId}\0${preceding}`;
                    const precedingEntry = precedingKey === undefined ? undefined : rawBodiesByKey.get(precedingKey);
                    const payload = precedingEntry && precedingKey !== undefined ? decodeBody(precedingKey, precedingEntry) : undefined;
                    return { ...day, ...(payload && preceding !== undefined ? { precedingSummary: { dayStartAtMs: preceding, payload } } : {}) };
                });
                slot.settled = { status: 'fulfilled', value: { summaries, missingDays } };
            } catch (error) {
                slot.settled = { status: 'rejected', reason: error };
            }
        }
    }

    return slots.map(slot => slot.settled!);
}

/** All summary mutation paths acquire this row after the current record row. */
async function lockSummary(key: ProviderAccountUsageDayKey, storage: SummaryStorage) {
    await storage.providerAccountUsageDaySummary.updateMany({ where: { accountId: key.accountId, recordId: key.recordId, dayStartAt: new Date(key.dayStartAtMs) },
        data: { dayStartAt: new Date(key.dayStartAtMs) } });
}

/** Validate the stored envelope for this day and preserve the Account's admitted content mode. */
export function daySummaryContentMatches(payload: StoredProviderAccountUsageDaySummaryV1,
    recordId: string, dayStartAtMs: number, mode: 'plain' | 'encrypted'): boolean {
    return mode === 'plain' ? payload.content.t === 'plain'
        && matchesProviderAccountUsageDaySummaryIdentityV1(payload.content.v, { recordId, dayStartAtMs })
        : payload.content.t === 'encrypted' && isAccountScopedBlobCiphertextForKind({
            kind: 'provider_account_usage_day_summary', ciphertext: payload.content.c,
        });
}

export async function writeProviderAccountUsageDaySummary(params: Readonly<{ accountId: string; value: Write }>,
    storage: SummaryStorage): Promise<'written' | 'noop' | 'summary_conflict'> {
    const { value } = params;
    const key = { accountId: params.accountId, recordId: value.recordId, dayStartAtMs: value.dayStartAtMs };
    await lockProviderAccountUsageCurrentRecord(key, storage);
    const dayStartAt = new Date(key.dayStartAtMs);
    const where = { accountId_recordId_dayStartAt: { accountId: key.accountId, recordId: key.recordId, dayStartAt } };
    const coverage = await readProviderAccountUsageHistoryCoverage({ accountId: key.accountId, recordId: key.recordId,
        range: { startAtMs: key.dayStartAtMs, endAtMs: key.dayStartAtMs + PROVIDER_ACCOUNT_USAGE_DAY_MS } }, storage);
    if (!sameProviderAccountUsageHistoryCoverage(value.payload.coverage, coverage)) return 'summary_conflict';
    const row = await storage.providerAccountUsageDaySummary.findUnique({ where, select: { payload: true } });
    const retained = row && StoredProviderAccountUsageDaySummaryV1Schema.safeParse(row.payload);
    // The current-record lock serializes accepted history, replacement and retention.
    // An exact replay has already published. A different body must identify
    // its basis because append and prune can restore an earlier coverage pair.
    if (retained?.success && isDeepStrictEqual(retained.data, value.payload)) return 'noop';
    const retainedBasis = retained?.success ? computeProviderAccountUsageDaySummaryBasisDigest(retained.data) : undefined;
    if (value.baseSummaryDigest !== retainedBasis) return 'summary_conflict';
    // With the same basis and coverage, another producer may reseal the same facts.
    if (retained?.success && retained.data.encoding === value.payload.encoding
        && retained.data.clockBoundsVersion === value.payload.clockBoundsVersion
        && sameProviderAccountUsageHistoryCoverage(retained.data.coverage, coverage)
        && daySummaryContentMatches(retained.data, key.recordId, key.dayStartAtMs, value.payload.content.t)) return 'noop';

    await lockSummary(key, storage);
    const data = { accountId: key.accountId, recordId: key.recordId, dayStartAt, payload: value.payload as Prisma.InputJsonValue };
    await storage.providerAccountUsageDaySummary.upsert({ where, create: data, update: { payload: data.payload } });
    await clearProviderAccountUsagePendingDay(key, storage);
    return 'written';
}

export async function readExpiredProviderAccountUsageSummaryDays(params: Readonly<{ cutoff: Date; limit: number; after?: ProviderAccountUsageDayKey }>, storage: SummaryStorage) {
    const after = params.after;
    const mysql = getDbProviderFromEnv(process.env, 'postgres') === 'mysql';
    // Match the SQL-owned pending-day index. MySQL functional indexes retain
    // NULL entries; the identical CASE expression excludes compacted days.
    const pendingDay = mysql ? prismaRuntime.sql`(CASE WHEN ${coverageCount()} > 0 THEN s.${name('dayStartAt')} ELSE NULL END)`
        : prismaRuntime.sql`s.${name('dayStartAt')}`;
    const positive = mysql ? prismaRuntime.empty : prismaRuntime.sql`AND ${coverageCount()} > 0`;
    const cursor = after ? prismaRuntime.sql`AND (${pendingDay} > ${timestamp(after.dayStartAtMs)}
        OR (${pendingDay} = ${timestamp(after.dayStartAtMs)} AND s.${name('accountId')} > ${after.accountId})
        OR (${pendingDay} = ${timestamp(after.dayStartAtMs)} AND s.${name('accountId')} = ${after.accountId} AND s.${name('recordId')} > ${after.recordId}))` : prismaRuntime.empty;
    const rows = await storage.$queryRaw<Array<{ accountId: string; recordId: string; dayStartAt: Date | number | bigint }>>(prismaRuntime.sql`
        SELECT s.${name('accountId')}, s.${name('recordId')}, s.${name('dayStartAt')}
        FROM ${name('ProviderAccountUsageDaySummary')} s WHERE ${pendingDay} < ${timestamp(params.cutoff.getTime())} ${positive}
            AND EXISTS (SELECT 1 FROM ${name('ProviderAccountUsageHistory')} h
                WHERE h.${name('accountId')} = s.${name('accountId')} AND h.${name('recordId')} = s.${name('recordId')}
                    AND h.${name('observedAt')} >= s.${name('dayStartAt')} AND h.${name('observedAt')} < ${dayEnd(prismaRuntime.sql`s.${name('dayStartAt')}`)}
                    AND h.${name('observedAt')} < ${timestamp(params.cutoff.getTime())}) ${cursor}
        ORDER BY ${pendingDay}, s.${name('accountId')}, s.${name('recordId')} LIMIT ${params.limit}`);
    return rows.map(row => ({ accountId: row.accountId, recordId: row.recordId, dayStartAtMs: atMs(row.dayStartAt) }));
}

/** The server compacts only proven source rows; it never opens or derives summary content. */
export async function pruneProviderAccountUsageSummaryDetail(params: ProviderAccountUsageDayKey & Readonly<{ cutoff: Date; limit: number; dryRun: boolean;
    afterHistory?: Readonly<{ id: string; observedAtMs: number }> }>, storage: SummaryStorage & Pick<TransactionClient, 'sessionPendingMessage'>) {
    if (!params.dryRun) {
        // Match accepted-write lock order (record, then summary), without the
        // Account lock. No external await or plaintext rollup happens here.
        await lockProviderAccountUsageCurrentRecord(params, storage);
        await lockSummary(params, storage);
    }
    const row = await storage.providerAccountUsageDaySummary.findUnique({ where: { accountId_recordId_dayStartAt: {
        accountId: params.accountId, recordId: params.recordId, dayStartAt: new Date(params.dayStartAtMs) } }, select: { payload: true } });
    if (!row) return { deleted: 0, hasMoreInDay: false };
    const payload = parsePayload(row.payload);
    // PUT established this proof once. The accepted material owner invalidates
    // it atomically under the same current-record lock; each partial batch can
    // trust it instead of recounting the shrinking day repeatedly.
    const coverage = payload.coverage;
    if (coverage.observationCount === 0) return { deleted: 0, hasMoreInDay: false };
    const after = params.afterHistory;
    const rows = await storage.providerAccountUsageHistory.findMany({ where: { ...dayWhere(params),
        observedAt: { gte: new Date(params.dayStartAtMs), lt: new Date(Math.min(params.cutoff.getTime(), params.dayStartAtMs + PROVIDER_ACCOUNT_USAGE_DAY_MS)) },
        ...(after ? { OR: [{ observedAt: { gt: new Date(after.observedAtMs) } }, { observedAt: new Date(after.observedAtMs), id: { gt: after.id } }] } : {}),
    }, orderBy: [{ observedAt: 'asc' }, { id: 'asc' }], take: params.limit + 1, select: { id: true, observedAt: true } });
    const candidates = rows.slice(0, params.limit);
    const last = candidates.at(-1);
    const witnesses = last ? await readOwnedPendingResetWitnesses(params, storage) : undefined;
    const selected = candidates.filter(row => witnesses?.get(row.id) !== row.observedAt.getTime());
    const result = { deleted: selected.length, hasMoreInDay: rows.length > params.limit,
        ...(last ? { afterHistory: { id: last.id, observedAtMs: last.observedAt.getTime() } } : {}) };
    if (params.dryRun || selected.length === 0) return result;
    let deleted = 0;
    for (const chunk of portableQueryChunks({ values: selected.map(row => row.id), bindingsPerValue: 1, fixedBindings: 2 })) {
        deleted += (await storage.providerAccountUsageHistory.deleteMany({ where: { accountId: params.accountId, recordId: params.recordId, id: { in: [...chunk] } } })).count;
    }
    const remaining = coverage.observationCount - deleted;
    let frontier = remaining ? coverage.frontier : null;
    if (frontier && selected.some(row => row.id === frontier?.id)) {
        const latest = await storage.providerAccountUsageHistory.findFirst({ where: dayWhere(params),
            orderBy: [{ observedAt: 'desc' }, { id: 'desc' }], select: { id: true, observedAt: true } });
        frontier = latest && { id: latest.id, observedAtMs: latest.observedAt.getTime() };
    }
    await storage.providerAccountUsageDaySummary.update({ where: { accountId_recordId_dayStartAt: {
        accountId: params.accountId, recordId: params.recordId, dayStartAt: new Date(params.dayStartAtMs) } },
        data: { payload: { ...payload, coverage: { observationCount: remaining, frontier } } as Prisma.InputJsonValue } });
    await clearProviderAccountUsagePageProjection(params, storage);
    return { ...result, deleted };
}

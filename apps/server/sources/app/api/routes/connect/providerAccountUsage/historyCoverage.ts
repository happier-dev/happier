import { prismaRuntime, type TransactionClient } from '@/storage/prisma';
import { usageObservedAtMs, usageSqlName as name, usageSqlTimestamp as timestamp } from './storageSql';

export interface ProviderAccountUsageHistoryCoverage {
    readonly observationCount: number;
    readonly frontier: Readonly<{ id: string; observedAtMs: number }> | null;
}

/** A retained document proves the exact accepted count and ordered frontier. */
export function sameProviderAccountUsageHistoryCoverage(left: ProviderAccountUsageHistoryCoverage,
    right: ProviderAccountUsageHistoryCoverage): boolean {
    return left.observationCount === right.observationCount && left.frontier?.id === right.frontier?.id
        && left.frontier?.observedAtMs === right.frontier?.observedAtMs;
}

type CoverageRange = Readonly<{
    accountId: string;
    recordId: string;
    range: Readonly<{ startAtMs: number; endAtMs: number }>;
    through?: NonNullable<ProviderAccountUsageHistoryCoverage['frontier']>;
}>;

function rankedHistoryCoverage({ accountId, recordId, range, through }: CoverageRange) {
    const id = name('id');
    const observed = name('observedAt');
    const upperBound = through ? prismaRuntime.sql`AND (${observed} < ${timestamp(through.observedAtMs)}
        OR (${observed} = ${timestamp(through.observedAtMs)} AND ${id} <= ${through.id}))` : prismaRuntime.empty;
    return prismaRuntime.sql`SELECT ${name('recordId')}, ${id}, ${usageObservedAtMs(observed)} AS ${name('observedAtMs')},
        COUNT(*) OVER () AS ${name('observationCount')},
        ROW_NUMBER() OVER (ORDER BY ${observed} DESC, ${id} DESC) AS ${name('position')}
        FROM ${name('ProviderAccountUsageHistory')}
        WHERE ${name('accountId')} = ${accountId} AND ${name('recordId')} = ${recordId}
            AND ${observed} >= ${timestamp(range.startAtMs)} AND ${observed} < ${timestamp(range.endAtMs)} ${upperBound}`;
}

export function selectProviderAccountUsageHistoryCoverage(input: CoverageRange) {
    return prismaRuntime.sql`SELECT ${name('recordId')}, ${name('id')}, ${name('observedAtMs')}, ${name('observationCount')}
        FROM (${rankedHistoryCoverage(input)}) ranked WHERE ${name('position')} = 1`;
}

export type HistoryCoverageRow = Readonly<{ recordId: string; id: string; observedAtMs: number | bigint; observationCount: number | bigint }>;

export function projectHistoryCoverage(row: Pick<HistoryCoverageRow, 'id' | 'observedAtMs' | 'observationCount'> | undefined): ProviderAccountUsageHistoryCoverage {
    return row ? { observationCount: Number(row.observationCount), frontier: { id: row.id, observedAtMs: Number(row.observedAtMs) } }
        : { observationCount: 0, frontier: null };
}

export async function readProviderAccountUsageHistoryCoverage(input: CoverageRange,
    storage: Pick<TransactionClient, '$queryRaw'>): Promise<ProviderAccountUsageHistoryCoverage> {
    const [row] = await storage.$queryRaw<HistoryCoverageRow[]>(selectProviderAccountUsageHistoryCoverage(input));
    return projectHistoryCoverage(row);
}

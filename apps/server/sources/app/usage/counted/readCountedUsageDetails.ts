import type { UsageAnalyticsContribution } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { Tx } from '@/storage/inTx';
import { assertUsageReaderOpen } from '../query/projectUsageAnalyticsDemands';
import type { CountedSelection } from './readCountedUsage';
import { fromUsageCountedContribution, usageCountedAmountColumns, usageCountedSourceColumns, type UsageCountedContributionRow } from './usageCountedRow';

// Fetch ahead inside the snapshot. Only the cursor binds parameters, and delivery keeps its 256-row frames.
const countedDetailReadRows = 2048;

const detailSourceColumns = usageCountedSourceColumns.filter(name =>
    name !== 'publicEligible' && name !== 'nativeSourceKey' && name !== 'connectedAccount');
const detailColumns = [
    ...detailSourceColumns, ...usageCountedAmountColumns,
    'contributionId', 'events', 'contributions', 'observedAt', 'createdAt', 'lastAt', 'contextCreatedAt', 'contextOrderId',
    'sessionId', 'turnId', 'reportedTotalId', 'contextUsedTokens', 'contextWindowTokens', 'id',
] as const;
const jsonColumns = ['connectedAccount', 'costBreakdown', 'reportedTotalContributionIds'] as const;
type DetailRow = Omit<UsageCountedContributionRow, typeof jsonColumns[number] | 'contributionId'>
    & { [key in typeof jsonColumns[number]]: string | null }
    & { id: number; createdAt: Date; contributionId: string };

function parseDetailJson(value: string | null): UsageCountedContributionRow[typeof jsonColumns[number]] {
    return value === null ? null : JSON.parse(value);
}

/** Capture demanded single rows in key order in the same read snapshot as their totals. */
export async function* readCountedUsageDetailPages(tx: Tx, selection: CountedSelection,
    isReaderClosed?: () => boolean, evidenceOnly = false): AsyncGenerator<UsageAnalyticsContribution[]> {
    const { sql, col, field, counted, contributions, timestamp, exactText, textType } = selection;
    const evidence = evidenceOnly ? sql.sql`AND ${field('sessionId')} IS NOT NULL AND ${field('turnId')} IS NOT NULL` : sql.empty;
    const observedAt = field('observedAt');
    const order = [observedAt, field('createdAt'), exactText(field('contributionId')), field('id')];
    const fields = [
        ...detailColumns.map(name => sql.sql`${field(name)} AS ${col(name)}`),
        ...jsonColumns.map(name => sql.sql`CAST(${field(name)} AS ${textType}) AS ${col(name)}`),
    ];
    let cursor: DetailRow | undefined;
    while (true) {
        assertUsageReaderOpen(isReaderClosed);
        const firstAt = cursor === undefined ? undefined : timestamp(cursor.observedAt.getTime());
        // The scalar condition also lets the account/time index seek past earlier pages on a long range.
        const after = cursor === undefined ? sql.empty : sql.sql`AND ${observedAt} >= ${firstAt}
            AND (${sql.join(order)}) > (${firstAt}, ${timestamp(cursor.createdAt.getTime())},
                ${exactText(sql.sql`${cursor.contributionId}`)}, ${cursor.id})`;
        const rows: DetailRow[] = await tx.$queryRaw<DetailRow[]>(sql.sql`
            SELECT ${sql.join(fields)} FROM ${counted} WHERE ${contributions} ${evidence} ${after}
            ORDER BY ${sql.join(order)} LIMIT ${countedDetailReadRows}`);
        if (!rows.length) return;
        assertUsageReaderOpen(isReaderClosed);
        const page = rows.map(row => {
            const contribution = fromUsageCountedContribution({ ...row,
                connectedAccount: parseDetailJson(row.connectedAccount),
                costBreakdown: parseDetailJson(row.costBreakdown),
                reportedTotalContributionIds: parseDetailJson(row.reportedTotalContributionIds),
            });
            if (!contribution) throw new Error('Expected counted detail contribution');
            return contribution;
        });
        cursor = rows[rows.length - 1];
        yield page;
        if (rows.length < countedDetailReadRows) return;
    }
}

import type { Prisma } from '@prisma/client';
import {
    hasCompleteCostMeasurement, type HomeEconomicsOverviewV1, type HomeEconomicsPeriodV1,
} from '@happier-dev/protocol/home/economics';

import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';

import { dayBounds, isErasedEconomicsAccountId, measuredVoice, normalizeCostMeasurementMask, readOperatorCostRateVersions } from './operatorCosts';
import { readVoiceDayCorrections } from './operatorEconomicsVoice';
import { PENDING_POLAR_REFUND_REVERSAL } from '@/app/billing/revenueLedger';

export type OperatorEconomicsPeriod = Readonly<HomeEconomicsPeriodV1>;

type RevenueTotal = OperatorEconomicsPeriod['revenue'][number] & {
    product?: { provider: string; featureKey: string | null };
};
type CostTotal = OperatorEconomicsPeriod['costs'][number];
type FixedCost = OperatorEconomicsPeriod['fixedCosts'][number];
type SqlNumericValue = number | bigint | string | null;
type RevenueGroupRow = {
    accountId?: string | null;
    currency: string | null;
    provider?: string;
    featureKey?: string | null;
    feeEstimated: SqlNumericValue;
    grossCents: SqlNumericValue;
    feeCents: SqlNumericValue;
    netCents: SqlNumericValue;
    accountsWithPositiveRevenue?: SqlNumericValue;
    missingSnapshotDay?: SqlNumericValue;
    pendingRevenue: SqlNumericValue;
};
/** Currency totals hide who paid, so the Home-wide read carries the count beside them. */
type OperatorEconomicsPeriodRead = Omit<OperatorEconomicsPeriod, 'revenue'> & Readonly<{
    revenue: RevenueTotal[];
    accountsWithPositiveRevenue?: number;
}>;

const costAmounts = { voiceCents: true, analyticsCents: true, growthCents: true,
    alwaysOnCents: true, sandboxCents: true, storageCents: true,
    relayCents: true, resetsEstimatedCents: true, totalCents: true } as const;

function visibleAccountId(accountId: string | null): string | null {
    return accountId !== null && isErasedEconomicsAccountId(accountId) ? null : accountId;
}

function sqlNumber(value: SqlNumericValue): number {
    return Number(value ?? 0) || 0;
}

/** Complete indexed period projection for an Account, ranking or export. */
export async function readOperatorEconomicsPeriod(
    fromDay: string, toDay: string, accountId?: string,
): Promise<OperatorEconomicsPeriod> {
    return await readPeriod(fromDay, toDay, accountId);
}

export async function readOperatorEconomicsOverviewInTx(
    tx: Tx, fromDay: string, toDay: string,
): Promise<HomeEconomicsOverviewV1 & { accountsWithPositiveRevenue: number }> {
    const period = await readOperatorEconomicsPeriodInTx(tx, fromDay, toDay, null);
    const [{ accountId: _accountId, ...cost } = { accountId: null }] = period.costs;
    return {
        revenue: period.revenue.map(({ accountId: _accountId, ...totals }) => totals),
        costs: 'totalCents' in cost ? cost : null,
        fixedCosts: [...period.fixedCosts],
        ...(period.periodStatus ? { periodStatus: period.periodStatus } : {}),
        accountsWithPositiveRevenue: period.accountsWithPositiveRevenue ?? 0,
    };
}

/** Aggregate at the source without transporting per-Account rows to Overview. */
export async function readOperatorEconomicsOverview(
    fromDay: string, toDay: string,
): Promise<HomeEconomicsOverviewV1 & { accountsWithPositiveRevenue: number }> {
    return await inReadSnapshot(tx => readOperatorEconomicsOverviewInTx(tx, fromDay, toDay));
}

export async function readOperatorEconomicsAccountsWithPositiveRevenueInTx(
    tx: Tx, fromDay: string, toDay: string,
): Promise<number> {
    const start = dayBounds(fromDay).start;
    const end = dayBounds(toDay).start;
    if (end <= start) throw new Error('invalid_operator_cost_period');
    const { sql, id, revenueAccountsCtes } = buildRevenueAccountsCtes(start, end, null, false);
    const rows = await tx.$queryRaw<Array<{ accountsWithPositiveRevenue: SqlNumericValue }>>(sql.sql`
        WITH ${revenueAccountsCtes}
        SELECT COUNT(DISTINCT ${id('accountId')}) AS ${id('accountsWithPositiveRevenue')}
        FROM revenue_accounts
        WHERE ${id('grossCents')} > 0`);
    return sqlNumber(rows[0]?.accountsWithPositiveRevenue ?? 0);
}

/** Single-statement count of Accounts with positive recognized gross revenue for analysis overview. */
export async function readOperatorEconomicsAccountsWithPositiveRevenue(
    fromDay: string, toDay: string,
): Promise<number> {
    return await inReadSnapshot(
        tx => readOperatorEconomicsAccountsWithPositiveRevenueInTx(tx, fromDay, toDay),
        { singleStatementRead: true },
    );
}

async function readPeriod(
    fromDay: string, toDay: string, accountId: string | null | undefined,
): Promise<OperatorEconomicsPeriodRead> {
    // Match Voice corrections to the same rollups used for the period base sums.
    return await inReadSnapshot(tx => readOperatorEconomicsPeriodInTx(tx, fromDay, toDay, accountId));
}

export type ReadOperatorEconomicsPeriodOptions = Readonly<{
    includeFixedCosts?: boolean;
}>;

export async function readOperatorEconomicsPeriodInTx(
    tx: Tx, fromDay: string, toDay: string, accountId: string | null | undefined,
    groupByProduct = false,
    options?: ReadOperatorEconomicsPeriodOptions,
): Promise<OperatorEconomicsPeriodRead> {
    const start = dayBounds(fromDay).start;
    const end = dayBounds(toDay).start;
    if (end <= start) throw new Error('invalid_operator_cost_period');
    const accountWhere = accountId ? { accountId } : {};
    const overview = accountId === null;
    const lastMonth = new Date(end.getTime() - 1).toISOString().slice(0, 7);
    const costWhere = { dayKey: { gte: fromDay, lt: toDay }, ...accountWhere };

    // Interactive transactions share one connection; run each query sequentially.
    const periodDays = (end.getTime() - start.getTime()) / 86_400_000;
    const revenueGroups = await readRevenueGroupsInTx(tx, start, end, accountId, {
        fromDay, toDay, days: periodDays,
    }, groupByProduct);
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth();
    const open = start.getTime() < Date.UTC(year, month + 1, 1) && end.getTime() > Date.UTC(year, month, 1);
    const pendingRevenue = sqlNumber(revenueGroups[0]?.pendingRevenue ?? 0) !== 0;
    const periodStatus = open || pendingRevenue ? { periodStatus: { open, pendingRevenue } } : {};
    const rollupGroups = overview
        ? (await tx.accountDailyCostRollup.groupBy({ by: ['measuredMask'], where: costWhere, _sum: costAmounts }))
            .map(group => ({ ...group, accountId: '', _count: { _all: 0 } }))
        : await tx.accountDailyCostRollup.groupBy({ by: ['accountId', 'measuredMask'], where: costWhere, _count: { _all: true }, _sum: costAmounts });
    const includeFixedCosts = options?.includeFixedCosts ?? true;
    const fixedCosts: FixedCost[] = accountId || !includeFixedCosts
        ? []
        : await tx.operatorFixedCostEntry.findMany({
            where: { monthKey: { gte: fromDay.slice(0, 7), lte: lastMonth } },
            select: { monthKey: true, category: true, amountCents: true, currency: true },
        });
    const rateVersions = await readOperatorCostRateVersions(tx);

    const revenue = new Map<string, RevenueTotal>();
    for (const group of revenueGroups) {
        if (group.currency === null) continue;
        const visibleId = visibleAccountId(overview ? null : (group.accountId ?? null));
        const product = group.provider === undefined ? undefined
            : { provider: group.provider, featureKey: group.featureKey ?? null };
        const key = product ? JSON.stringify([visibleId, group.currency, product]) : `${visibleId ?? ''}\0${group.currency}`;
        const previous = revenue.get(key);
        revenue.set(key, {
            accountId: visibleId,
            currency: group.currency,
            ...(product ? { product } : {}),
            grossCents: (previous?.grossCents ?? 0) + sqlNumber(group.grossCents),
            feeCents: (previous?.feeCents ?? 0) + sqlNumber(group.feeCents),
            netCents: (previous?.netCents ?? 0) + sqlNumber(group.netCents),
            feeEstimated: (previous?.feeEstimated ?? false) || sqlNumber(group.feeEstimated) !== 0,
        });
    }
    const costs = new Map<string, CostTotal>();
    const snapshotDaysByAccount = new Map<string, number>();
    for (const group of rollupGroups) {
        snapshotDaysByAccount.set(group.accountId,
            (snapshotDaysByAccount.get(group.accountId) ?? 0) + group._count._all);
        const visibleId = overview ? null : visibleAccountId(group.accountId);
        const key = visibleId ?? '';
        const previous = costs.get(key);
        const measuredMask = normalizeCostMeasurementMask(group.measuredMask);
        costs.set(key, {
            accountId: visibleId,
            voiceCents: (previous?.voiceCents ?? 0) + (group._sum.voiceCents ?? 0),
            analyticsCents: (previous?.analyticsCents ?? 0) + (group._sum.analyticsCents ?? 0),
            growthCents: (previous?.growthCents ?? 0) + (group._sum.growthCents ?? 0),
            alwaysOnCents: (previous?.alwaysOnCents ?? 0) + (group._sum.alwaysOnCents ?? 0),
            sandboxCents: (previous?.sandboxCents ?? 0) + (group._sum.sandboxCents ?? 0),
            storageCents: (previous?.storageCents ?? 0) + (group._sum.storageCents ?? 0),
            relayCents: (previous?.relayCents ?? 0) + (group._sum.relayCents ?? 0),
            resetsEstimatedCents: (previous?.resetsEstimatedCents ?? 0) + (group._sum.resetsEstimatedCents ?? 0),
            totalCents: (previous?.totalCents ?? 0) + (group._sum.totalCents ?? 0),
            measuredMask: previous ? previous.measuredMask & measuredMask : measuredMask,
        });
    }
    if (rateVersions.length > 0) {
        for (const day of await readVoiceDayCorrections(tx, start, end, rateVersions, accountId ?? undefined)) {
            const key = overview ? '' : day.accountId;
            const existing = costs.get(key);
            if (day.dollars === null) {
                if (day.incomplete && existing) existing.measuredMask &= ~measuredVoice;
                continue;
            }
            const previous = existing ?? {
                accountId: overview ? null : day.accountId, voiceCents: 0, analyticsCents: 0, growthCents: 0,
                alwaysOnCents: 0, sandboxCents: 0, storageCents: 0, relayCents: 0,
                resetsEstimatedCents: 0, totalCents: 0, measuredMask: 0,
            };
            // Replace the known daily subtotal without double-counting or writing.
            const voiceCents = Math.round(day.dollars * 100) - (day.snapshotVoiceCents ?? 0);
            const measuredMask = day.snapshotVoiceCents === null ? 0
                : day.incomplete ? previous.measuredMask & ~measuredVoice : previous.measuredMask;
            costs.set(key, { ...previous, voiceCents: previous.voiceCents + voiceCents,
                totalCents: previous.totalCents + voiceCents, measuredMask });
        }
    }
    if (overview) {
        const cost = costs.get('');
        if (cost && sqlNumber(revenueGroups[0]?.missingSnapshotDay ?? 0) !== 0) cost.measuredMask = 0;
        return { revenue: [...revenue.values()], costs: [...costs.values()], fixedCosts, ...periodStatus,
            accountsWithPositiveRevenue: sqlNumber(revenueGroups[0]?.accountsWithPositiveRevenue ?? 0) };
    }
    for (const [rawId, days] of snapshotDaysByAccount) {
        if (days < periodDays) {
            const cost = costs.get(visibleAccountId(rawId) ?? '');
            if (cost) cost.measuredMask = 0;
        }
    }
    for (const [id, cost] of costs) {
        if (id && !snapshotDaysByAccount.has(id)) cost.measuredMask = 0;
    }
    return { revenue: [...revenue.values()], costs: [...costs.values()], fixedCosts, ...periodStatus };
}

/**
 * Build the shared CTEs (`progress`, `immediate_movements`, `revenue_arms`, `revenue_accounts`)
 * for non-amortized (`recognitionEndsAt IS NULL`) and service-month-recognized
 * annual revenue with cent-exact parity to `recognizedRevenuePeriod` across
 * SQLite, PostgreSQL, and MySQL.
 *
 * Enforces CTE materialization (`NO_MERGE` on MySQL 8.0, `AS MATERIALIZED` on
 * SQLite/PostgreSQL) so query optimizers do not inline chained CTE expressions
 * into an exponential AST.
 */
function buildRevenueAccountsCtes(
    start: Date,
    end: Date,
    accountId: string | null | undefined,
    groupByProduct: boolean,
) {
    const { sql, identifier: id, dialect } = storageSql();
    const startYm = start.getUTCFullYear() * 12 + (start.getUTCMonth() + 1);
    const endYm = end.getUTCFullYear() * 12 + (end.getUTCMonth() + 1);
    const accountFilter = accountId ? sql.sql`AND ${id('accountId')} = ${accountId}` : sql.empty;
    const productCols = groupByProduct ? sql.sql`${id('provider')}, ${id('featureKey')},` : sql.empty;
    const dimensionCols = sql.sql`${id('accountId')}, ${productCols}`;
    const groupBy = sql.sql`${dimensionCols} ${id('currency')}`;
    const sourceProduct = sql.sql`COALESCE(movement.${id('featureKey')}, (
        SELECT purchase.${id('featureKey')} FROM ${id('BillingRevenueEntry')} AS purchase
        WHERE purchase.${id('id')} = movement.${id('relatedEntryId')}
    ))`;
    const sourceDimensions = groupByProduct
        ? sql.sql`${id('accountId')}, ${id('provider')}, ${sourceProduct} AS ${id('featureKey')},`
        : dimensionCols;

    const startVal = dialect === 'sqlite'
        ? sql.sql`${start.getTime()}`
        : dialect === 'mysql'
            ? sql.sql`${start}`
            : sql.sql`CAST(${start.toISOString()} AS TIMESTAMP)`;
    const endVal = dialect === 'sqlite'
        ? sql.sql`${end.getTime()}`
        : dialect === 'mysql'
            ? sql.sql`${end}`
            : sql.sql`CAST(${end.toISOString()} AS TIMESTAMP)`;

    const toFloat = (expr: Prisma.Sql) => dialect === 'sqlite'
        ? sql.sql`CAST(${expr} AS REAL)`
        : dialect === 'mysql'
            ? sql.sql`((${expr}) + 0.0e0)`
            : sql.sql`CAST(${expr} AS DOUBLE PRECISION)`;
    const zeroFloat = dialect === 'sqlite'
        ? sql.raw('0.0')
        : dialect === 'mysql'
            ? sql.raw('0.0e0')
            : sql.raw('CAST(0 AS DOUBLE PRECISION)');
    const oneFloat = dialect === 'sqlite'
        ? sql.raw('1.0')
        : dialect === 'mysql'
            ? sql.raw('1.0e0')
            : sql.raw('CAST(1 AS DOUBLE PRECISION)');
    const halfFloat = dialect === 'sqlite'
        ? sql.raw('0.5')
        : dialect === 'mysql'
            ? sql.raw('0.5e0')
            : sql.raw('CAST(0.5 AS DOUBLE PRECISION)');
    const clampOne = (expr: Prisma.Sql) => dialect === 'sqlite'
        ? sql.sql`MIN(${oneFloat}, ${expr})`
        : sql.sql`LEAST(${oneFloat}, ${expr})`;

    const materialized = dialect === 'mysql' ? sql.empty : sql.raw('MATERIALIZED ');
    const noMerge = (cteName: string) => dialect === 'mysql' ? sql.raw(`/*+ NO_MERGE(${cteName}) */ `) : sql.empty;

    // Match JS Math.sign(amount) * Math.round(Math.abs(amount) * fraction) exactly (half-away-from-zero).
    const roundAccumulated = (amountCol: Prisma.Sql, fracCol: Prisma.Sql) => {
        const scaled = sql.sql`(ABS(${toFloat(amountCol)}) * ${fracCol})`;
        const sign = sql.sql`(CASE WHEN ${amountCol} < 0 THEN -1 WHEN ${amountCol} > 0 THEN 1 ELSE 0 END)`;
        if (dialect === 'sqlite') {
            return sql.sql`(${sign} * (CAST(${scaled} AS INTEGER) + CASE WHEN (${scaled} - CAST(${scaled} AS INTEGER)) >= ${halfFloat} THEN 1 ELSE 0 END))`;
        }
        const intType = sql.raw(dialect === 'mysql' ? 'SIGNED' : 'BIGINT');
        return sql.sql`(${sign} * (CAST(FLOOR(${scaled}) AS ${intType}) + CASE WHEN (${scaled} - FLOOR(${scaled})) >= ${halfFloat} THEN 1 ELSE 0 END))`;
    };

    const progressCtes = (() => {
        if (dialect === 'sqlite') {
            // Reuse each month boundary at most once (`b0` -> `b1`) and avoid `strftime` format parsing.
            const sqliteBoundary = (monthsExpr: Prisma.Sql) => sql.sql`(
                CASE WHEN pf_day <= 28
                    THEN (unixepoch(pf_first, '+' || (${monthsExpr}) || ' months') + (pf_day - 1) * 86400) * 1000 + pf_tod_ms
                    ELSE MIN(
                        unixepoch(pf_first, '+' || (${monthsExpr}) || ' months') + (pf_day - 1) * 86400,
                        unixepoch(pf_first, '+' || ((${monthsExpr}) + 1) || ' months') - 86400
                    ) * 1000 + pf_tod_ms END
            )`;
            return sql.sql`
                base_d AS MATERIALIZED (
                    SELECT
                        ${sourceDimensions}
                        ${id('currency')},
                        ${id('feeEstimated')},
                        ${id('grossCents')},
                        ${id('feeCents')},
                        ${id('netCents')},
                        CASE WHEN typeof(${id('recognitionStartsAt')}) = 'text'
                            THEN CAST(round(unixepoch(${id('recognitionStartsAt')}, 'subsec') * 1000) AS INTEGER)
                            ELSE CAST(${id('recognitionStartsAt')} AS INTEGER) END AS paid_from,
                        CASE WHEN typeof(${id('recognitionEndsAt')}) = 'text'
                            THEN CAST(round(unixepoch(${id('recognitionEndsAt')}, 'subsec') * 1000) AS INTEGER)
                            ELSE CAST(${id('recognitionEndsAt')} AS INTEGER) END AS paid_until,
                        date(CASE WHEN typeof(${id('recognitionStartsAt')}) = 'text'
                            THEN unixepoch(${id('recognitionStartsAt')})
                            ELSE ${id('recognitionStartsAt')} / 1000 END, 'unixepoch') AS pf_d,
                        date(CASE WHEN typeof(${id('recognitionEndsAt')}) = 'text'
                            THEN unixepoch(${id('recognitionEndsAt')})
                            ELSE ${id('recognitionEndsAt')} / 1000 END, 'unixepoch') AS pu_d
                    FROM ${id('BillingRevenueEntry')} AS movement
                    WHERE ${id('recognitionEndsAt')} > ${startVal}
                      AND ${id('recognitionStartsAt')} < ${endVal}
                      AND ${id('recognitionEndsAt')} > ${id('recognitionStartsAt')}
                      AND ${id('kind')} <> ${PENDING_POLAR_REFUND_REVERSAL}
                      ${accountFilter}
                ),
                base AS MATERIALIZED (
                    SELECT
                        ${dimensionCols}
                        ${id('currency')},
                        ${id('feeEstimated')},
                        ${id('grossCents')},
                        ${id('feeCents')},
                        ${id('netCents')},
                        paid_from,
                        paid_until,
                        ((paid_from % 86400000) + 86400000) % 86400000 AS pf_tod_ms,
                        substr(pf_d, 1, 7) || '-01' AS pf_first,
                        CAST(substr(pf_d, 9, 2) AS INTEGER) AS pf_day,
                        (CAST(substr(pu_d, 1, 4) AS INTEGER) * 12 + CAST(substr(pu_d, 6, 2) AS INTEGER))
                            - (CAST(substr(pf_d, 1, 4) AS INTEGER) * 12 + CAST(substr(pf_d, 6, 2) AS INTEGER)) AS mt0,
                        CASE WHEN ${startVal} > paid_from
                            THEN ${startYm} - (CAST(substr(pf_d, 1, 4) AS INTEGER) * 12 + CAST(substr(pf_d, 6, 2) AS INTEGER))
                            ELSE 0 END AS ms0,
                        CASE WHEN ${endVal} < paid_until
                            THEN ${endYm} - (CAST(substr(pf_d, 1, 4) AS INTEGER) * 12 + CAST(substr(pf_d, 6, 2) AS INTEGER))
                            ELSE 0 END AS me0
                    FROM base_d
                ),
                b0 AS MATERIALIZED (
                    SELECT
                        ${dimensionCols}
                        ${id('currency')},
                        ${id('feeEstimated')},
                        ${id('grossCents')},
                        ${id('feeCents')},
                        ${id('netCents')},
                        paid_from,
                        paid_until,
                        pf_first,
                        pf_day,
                        pf_tod_ms,
                        mt0,
                        ${sqliteBoundary(sql.raw('mt0'))} AS bt0,
                        ms0,
                        CASE WHEN ${startVal} <= paid_from THEN paid_from ELSE ${sqliteBoundary(sql.raw('ms0'))} END AS bs0,
                        me0,
                        CASE WHEN ${endVal} >= paid_until THEN paid_from ELSE ${sqliteBoundary(sql.raw('me0'))} END AS be0
                    FROM base
                ),
                b1 AS MATERIALIZED (
                    SELECT
                        ${dimensionCols}
                        ${id('currency')},
                        ${id('feeEstimated')},
                        ${id('grossCents')},
                        ${id('feeCents')},
                        ${id('netCents')},
                        paid_from,
                        paid_until,
                        mt0, bt0, ms0, bs0, me0, be0,
                        CASE WHEN paid_until = bt0 THEN bt0
                             WHEN paid_until < bt0 THEN ${sqliteBoundary(sql.raw('mt0 - 1'))}
                             ELSE ${sqliteBoundary(sql.raw('mt0 + 1'))} END AS bt1,
                        CASE WHEN ${startVal} <= paid_from OR ${startVal} = bs0 THEN bs0
                             WHEN ${startVal} < bs0 THEN ${sqliteBoundary(sql.raw('ms0 - 1'))}
                             ELSE ${sqliteBoundary(sql.raw('ms0 + 1'))} END AS bs1,
                        CASE WHEN ${endVal} >= paid_until OR ${endVal} = be0 THEN be0
                             WHEN ${endVal} < be0 THEN ${sqliteBoundary(sql.raw('me0 - 1'))}
                             ELSE ${sqliteBoundary(sql.raw('me0 + 1'))} END AS be1
                    FROM b0
                ),
                progress AS MATERIALIZED (
                    SELECT
                        ${dimensionCols}
                        ${id('currency')},
                        ${id('feeEstimated')},
                        ${id('grossCents')},
                        ${id('feeCents')},
                        ${id('netCents')},
                        MIN(1.0,
                            (CASE WHEN ${startVal} <= paid_from THEN 0.0
                                  WHEN ${startVal} = bs0 THEN CAST(ms0 AS REAL)
                                  WHEN ${startVal} < bs0 THEN CAST(ms0 - 1 AS REAL) + CAST(${startVal} - bs1 AS REAL) / CAST(bs0 - bs1 AS REAL)
                                  ELSE CAST(ms0 AS REAL) + CAST(${startVal} - bs0 AS REAL) / CAST(bs1 - bs0 AS REAL) END)
                            /
                            (CASE WHEN paid_until = bt0 THEN CAST(mt0 AS REAL)
                                  WHEN paid_until < bt0 THEN CAST(mt0 - 1 AS REAL) + CAST(paid_until - bt1 AS REAL) / CAST(bt0 - bt1 AS REAL)
                                  ELSE CAST(mt0 AS REAL) + CAST(paid_until - bt0 AS REAL) / CAST(bt1 - bt0 AS REAL) END)
                        ) AS from_frac,
                        CASE WHEN ${endVal} >= paid_until THEN 1.0
                             ELSE MIN(1.0,
                                 (CASE WHEN ${endVal} = be0 THEN CAST(me0 AS REAL)
                                       WHEN ${endVal} < be0 THEN CAST(me0 - 1 AS REAL) + CAST(${endVal} - be1 AS REAL) / CAST(be0 - be1 AS REAL)
                                       ELSE CAST(me0 AS REAL) + CAST(${endVal} - be0 AS REAL) / CAST(be1 - be0 AS REAL) END)
                                 /
                                 (CASE WHEN paid_until = bt0 THEN CAST(mt0 AS REAL)
                                       WHEN paid_until < bt0 THEN CAST(mt0 - 1 AS REAL) + CAST(paid_until - bt1 AS REAL) / CAST(bt0 - bt1 AS REAL)
                                       ELSE CAST(mt0 AS REAL) + CAST(paid_until - bt0 AS REAL) / CAST(bt1 - bt0 AS REAL) END)
                             ) END AS to_frac
                    FROM b1
                )`;
        }

        const boundaryOf = (baseExpr: Prisma.Sql, monthsExpr: Prisma.Sql) => dialect === 'mysql'
            ? sql.sql`DATE_ADD(${baseExpr}, INTERVAL (${monthsExpr}) MONTH)`
            : sql.sql`(${baseExpr} + make_interval(months => (${monthsExpr})))`;
        const boundary = (monthsExpr: Prisma.Sql) => boundaryOf(sql.raw('paid_from'), monthsExpr);
        const diffMsFloat = (later: Prisma.Sql, earlier: Prisma.Sql) => dialect === 'mysql'
            ? sql.sql`(TIMESTAMPDIFF(MICROSECOND, ${earlier}, ${later}) / 1000.0e0)`
            : sql.sql`CAST(EXTRACT(EPOCH FROM ((${later}) - (${earlier}))) * 1000 AS DOUBLE PRECISION)`;
        const ym = (col: Prisma.Sql) => dialect === 'mysql'
            ? sql.sql`(YEAR(${col}) * 12 + MONTH(${col}))`
            : sql.sql`(CAST(EXTRACT(YEAR FROM ${col}) AS INTEGER) * 12 + CAST(EXTRACT(MONTH FROM ${col}) AS INTEGER))`;
        const startYmSql = dialect === 'postgres' ? sql.sql`CAST(${startYm} AS INTEGER)` : sql.sql`${startYm}`;
        const endYmSql = dialect === 'postgres' ? sql.sql`CAST(${endYm} AS INTEGER)` : sql.sql`${endYm}`;
        const mTotal0 = sql.sql`(${ym(id('recognitionEndsAt'))} - ${ym(id('recognitionStartsAt'))})`;
        const mStart0 = sql.sql`(${startYmSql} - ${ym(id('recognitionStartsAt'))})`;
        const mEnd0 = sql.sql`(${endYmSql} - ${ym(id('recognitionStartsAt'))})`;

        // WHERE recognitionEndsAt > recognitionStartsAt guarantees total_months > 0 strictly.
        const totalMonthsExpr = sql.sql`(${toFloat(sql.raw('m_total'))} + CASE WHEN paid_until = ${boundary(sql.raw('m_total'))} THEN ${zeroFloat}
            ELSE ${diffMsFloat(sql.raw('paid_until'), boundary(sql.raw('m_total')))}
               / ${diffMsFloat(boundary(sql.raw('m_total + 1')), boundary(sql.raw('m_total')))} END)`;
        const fromMonthsExpr = sql.sql`(CASE WHEN ${startVal} <= paid_from THEN ${zeroFloat}
            WHEN ${startVal} = ${boundary(sql.raw('m_start'))} THEN ${toFloat(sql.raw('m_start'))}
            ELSE ${toFloat(sql.raw('m_start'))}
               + ${diffMsFloat(startVal, boundary(sql.raw('m_start')))}
               / ${diffMsFloat(boundary(sql.raw('m_start + 1')), boundary(sql.raw('m_start')))} END)`;
        const toMonthsExpr = sql.sql`(CASE WHEN ${endVal} = ${boundary(sql.raw('m_end'))} THEN ${toFloat(sql.raw('m_end'))}
            ELSE ${toFloat(sql.raw('m_end'))}
               + ${diffMsFloat(endVal, boundary(sql.raw('m_end')))}
               / ${diffMsFloat(boundary(sql.raw('m_end + 1')), boundary(sql.raw('m_end')))} END)`;

        return sql.sql`
            adjusted AS ${materialized}(
                SELECT
                    ${sourceDimensions}
                    ${id('currency')},
                    ${id('feeEstimated')},
                    ${id('grossCents')},
                    ${id('feeCents')},
                    ${id('netCents')},
                    ${id('recognitionStartsAt')} AS paid_from,
                    ${id('recognitionEndsAt')} AS paid_until,
                    CASE WHEN ${id('recognitionEndsAt')} < ${boundaryOf(id('recognitionStartsAt'), mTotal0)}
                         THEN ${mTotal0} - 1 ELSE ${mTotal0} END AS m_total,
                    CASE WHEN ${startVal} <= ${id('recognitionStartsAt')} THEN 0
                         WHEN ${startVal} < ${boundaryOf(id('recognitionStartsAt'), mStart0)}
                         THEN ${mStart0} - 1 ELSE ${mStart0} END AS m_start,
                    CASE WHEN ${endVal} >= ${id('recognitionEndsAt')} THEN 0
                         WHEN ${endVal} < ${boundaryOf(id('recognitionStartsAt'), mEnd0)}
                         THEN ${mEnd0} - 1 ELSE ${mEnd0} END AS m_end
                FROM ${id('BillingRevenueEntry')} AS movement
                WHERE ${id('recognitionEndsAt')} > ${startVal}
                  AND ${id('recognitionStartsAt')} < ${endVal}
                  AND ${id('recognitionEndsAt')} > ${id('recognitionStartsAt')}
                  AND ${id('kind')} <> ${PENDING_POLAR_REFUND_REVERSAL}
                  ${accountFilter}
            ),
            progress AS ${materialized}(
                SELECT ${noMerge('adjusted')}
                    ${dimensionCols}
                    ${id('currency')},
                    ${id('feeEstimated')},
                    ${id('grossCents')},
                    ${id('feeCents')},
                    ${id('netCents')},
                    ${clampOne(sql.sql`${fromMonthsExpr} / ${totalMonthsExpr}`)} AS from_frac,
                    CASE WHEN ${endVal} >= paid_until THEN ${oneFloat}
                         ELSE ${clampOne(sql.sql`${toMonthsExpr} / ${totalMonthsExpr}`)} END AS to_frac
                FROM adjusted
            )`;
    })();

    const revenueAccountsCtes = sql.sql`
        ${progressCtes},
        immediate_movements AS (
            SELECT ${sourceDimensions} ${id('currency')},
                ${id('feeEstimated')}, ${id('grossCents')}, ${id('feeCents')}, ${id('netCents')}
            FROM ${id('BillingRevenueEntry')} AS movement
            WHERE ${id('recognitionEndsAt')} IS NULL
              AND ${id('occurredAt')} >= ${startVal}
              AND ${id('occurredAt')} < ${endVal}
              AND ${id('kind')} <> ${PENDING_POLAR_REFUND_REVERSAL}
              ${accountFilter}
        ),
        revenue_arms AS (
            SELECT
                ${dimensionCols}
                ${id('currency')},
                MAX(CASE WHEN ${id('feeEstimated')} THEN 1 ELSE 0 END) AS ${id('feeEstimated')},
                SUM(${id('grossCents')}) AS ${id('grossCents')},
                SUM(${id('feeCents')}) AS ${id('feeCents')},
                SUM(${id('netCents')}) AS ${id('netCents')}
            FROM immediate_movements
            GROUP BY ${groupBy}
            UNION ALL
            SELECT ${noMerge('progress')}
                ${dimensionCols}
                ${id('currency')},
                MAX(CASE WHEN ${id('feeEstimated')} THEN 1 ELSE 0 END) AS ${id('feeEstimated')},
                SUM(${roundAccumulated(id('grossCents'), sql.raw('to_frac'))} - ${roundAccumulated(id('grossCents'), sql.raw('from_frac'))}) AS ${id('grossCents')},
                SUM(${roundAccumulated(id('feeCents'), sql.raw('to_frac'))} - ${roundAccumulated(id('feeCents'), sql.raw('from_frac'))}) AS ${id('feeCents')},
                SUM(${roundAccumulated(id('netCents'), sql.raw('to_frac'))} - ${roundAccumulated(id('netCents'), sql.raw('from_frac'))}) AS ${id('netCents')}
            FROM progress
            GROUP BY ${groupBy}
        ),
        revenue_accounts AS ${materialized}(
            SELECT
                ${dimensionCols}
                ${id('currency')},
                MAX(${id('feeEstimated')}) AS ${id('feeEstimated')},
                SUM(${id('grossCents')}) AS ${id('grossCents')},
                SUM(${id('feeCents')}) AS ${id('feeCents')},
                SUM(${id('netCents')}) AS ${id('netCents')}
            FROM revenue_arms
            GROUP BY ${groupBy}
        )`;
    return { sql, id, materialized, accountFilter, startVal, endVal, revenueAccountsCtes };
}

async function readRevenueGroupsInTx(
    tx: Tx,
    start: Date,
    end: Date,
    accountId: string | null | undefined,
    period: Readonly<{ fromDay: string; toDay: string; days: number }>,
    groupByProduct: boolean,
): Promise<RevenueGroupRow[]> {
    const { sql, id, materialized, accountFilter, startVal, endVal, revenueAccountsCtes } =
        buildRevenueAccountsCtes(start, end, accountId, groupByProduct);
    const overview = accountId === null;
    const pendingRevenue = sql.sql`CASE WHEN EXISTS (
        SELECT 1 FROM ${id('BillingRevenueEntry')}
        WHERE ${id('occurredAt')} >= ${startVal} AND ${id('occurredAt')} < ${endVal}
          AND (
            ${id('kind')} = ${PENDING_POLAR_REFUND_REVERSAL}
            OR (${id('provider')} = 'revenuecat' AND ${id('kind')} IN ('refund', 'refund_reversed')
                AND ${id('relatedEntryId')} IS NULL)
          )
          ${accountFilter}
    ) THEN 1 ELSE 0 END AS ${id('pendingRevenue')}`;
    return await tx.$queryRaw<RevenueGroupRow[]>(sql.sql`
        WITH ${revenueAccountsCtes}
        ${overview ? sql.sql`,
        snapshot_days AS ${materialized}(
            SELECT ${id('accountId')}, COUNT(*) AS ${id('days')}
            FROM ${id('AccountDailyCostRollup')}
            WHERE ${id('dayKey')} >= ${period.fromDay} AND ${id('dayKey')} < ${period.toDay}
            GROUP BY ${id('accountId')}
        ),
        overview_facts AS (
            SELECT ${pendingRevenue},
                (SELECT COUNT(DISTINCT ${id('accountId')}) FROM revenue_accounts WHERE ${id('grossCents')} > 0)
                    AS ${id('accountsWithPositiveRevenue')},
                CASE WHEN EXISTS (
                    SELECT 1 FROM snapshot_days WHERE ${id('days')} < ${period.days}
                ) OR EXISTS (
                    SELECT 1 FROM revenue_accounts AS revenue
                    WHERE revenue.${id('accountId')} IS NOT NULL AND NOT EXISTS (
                        SELECT 1 FROM snapshot_days AS snapshots
                        WHERE snapshots.${id('accountId')} = revenue.${id('accountId')}
                    )
                ) THEN 1 ELSE 0 END AS ${id('missingSnapshotDay')}
        ),
        currency_totals AS (
            SELECT
                ${id('currency')},
                MAX(${id('feeEstimated')}) AS ${id('feeEstimated')},
                SUM(${id('grossCents')}) AS ${id('grossCents')},
                SUM(${id('feeCents')}) AS ${id('feeCents')},
                SUM(${id('netCents')}) AS ${id('netCents')}
            FROM revenue_accounts
            GROUP BY ${id('currency')}
        )
        SELECT currency_totals.*, overview_facts.*
        FROM overview_facts LEFT JOIN currency_totals ON 1 = 1
        ORDER BY ${id('currency')}` : sql.sql`,
        period_facts AS (SELECT ${pendingRevenue})
        SELECT revenue_accounts.*, period_facts.*
        FROM period_facts LEFT JOIN revenue_accounts ON 1 = 1`}`);
}

/** Account facts for analysis, derived after the period reader reconciles daily costs and late Voice. */
export function projectOperatorEconomicsSubjects(period: OperatorEconomicsPeriodRead) {
    type Subject = {
        accountId: string | null;
        revenue: Omit<RevenueTotal, 'accountId'>[];
        cost?: CostTotal;
        paying: boolean;
        costsPartial: boolean;
    };
    const subjects = new Map<string | null, Subject>();
    function getSubject(accountId: string | null) {
        const existing = subjects.get(accountId);
        if (existing) return existing;
        const subject: Subject = { accountId, revenue: [], paying: false, costsPartial: true };
        subjects.set(accountId, subject);
        return subject;
    }
    for (const { accountId, ...revenue } of period.revenue) {
        const subject = getSubject(accountId);
        subject.revenue.push(revenue);
        subject.paying ||= accountId !== null && revenue.grossCents > 0;
    }
    for (const cost of period.costs) {
        const subject = getSubject(cost.accountId);
        subject.cost = cost;
        subject.costsPartial = !hasCompleteCostMeasurement(cost.measuredMask);
    }
    return subjects;
}

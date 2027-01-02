import { setImmediate } from 'node:timers/promises';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { hasUsageTimelineDemand, type UsageAnalyticsContribution, type UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { canonicalUsageModelPriceId } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { multiplyUsageMoney, readUsageMoney, usageMoneyToNumber, withUsageMoney } from '@happier-dev/protocol/usage/usageMoney';
import { sqlTextSetSubquery, sqlTimestampParam, storageSql } from '@/storage/storageSql';
import type { Tx } from '@/storage/inTx';
import { projectJoinedUsageWorkContribution } from '@happier-dev/protocol/usage/usageJoinedContributions';
import { assertUsageReaderOpen, completeUsageAnalyticsProjection } from '../query/projectUsageAnalyticsDemands';
import { inUsageAnalyticsSlices } from '../query/usageAnalyticsSlices';
import { countedAmountSelections, readCountedAmount, usageCountedPicoColumns } from './usageCountedAmounts';
import { flattenUsageCountedRow, fromUsageCountedContribution, usageCountedAmountColumns,
    usageCountedSourceColumns, type UsageCountedContributionRow, type UsageCountedRow } from './usageCountedRow';

type Sql = ReturnType<typeof storageSql>['sql']['empty'];
type CountedDateRange = NonNullable<UsageAnalyticsQueryRequest['dateRange']>;
const sourceColumns: ReadonlySet<string> = new Set([...usageCountedSourceColumns, 'amountMask']);
const descriptions = [
    'agentId', 'modelId', 'backendMode', 'projectKey', 'workspaceId', 'machineId', 'source',
    'path', 'execution', 'billingContext', 'costSource', 'currency', 'providerId',
    'providerConnectionId', 'providerAttribution', 'providerSource', 'connectedAccount',
] as const satisfies readonly (keyof UsageCountedContributionRow)[];
const chartColumns: ReadonlySet<string> = new Set([
    'agentId', 'modelId', 'backendMode', 'source', 'path', 'execution', 'billingContext',
    'costSource', 'currency', 'providerId',
]);

/** Build one admitted Account population for every reader of this snapshot. */
export async function prepareCountedUsageSelection(tx: Tx, accountId: string, query: UsageAnalyticsQueryRequest) {
    const { sql, identifier: col, dialect, mysql } = storageSql();
    const textType = sql.raw(mysql ? 'CHAR' : 'TEXT');
    const fact = sql.sql`${col('UsageCounted')} AS f`;
    const factField = (name: string) => sql.sql`f.${col(name)}`;
    const descriptionField = (name: string) => sql.sql`d.${col(name)}`;
    const field = (name: string) => sourceColumns.has(name) ? descriptionField(name) : factField(name);
    const descriptionJoin = sql.sql`JOIN ${col('UsageCountedSource')} AS d ON ${descriptionField('id')}`;
    const counted = sql.sql`${fact} ${descriptionJoin} = ${factField('sourceId')}`;
    const exactText = (column: Sql) => mysql ? sql.sql`CAST(${column} AS BINARY)` : column;
    const timestamp = (atMs: number) => sqlTimestampParam(sql, dialect, new Date(atMs));
    const epoch = (column: Sql) => {
        if (dialect === 'sqlite') return sql.sql`CAST(${column} AS INTEGER)`;
        if (mysql) return sql.sql`(TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', ${column}) DIV 1000)`;
        return sql.sql`CAST(EXTRACT(EPOCH FROM ${column}) * 1000 AS BIGINT)`;
    };
    const orderTime = (column: Sql) => {
        const unsigned = sql.sql`(${epoch(column)} + 8640000000000000)`;
        return dialect === 'sqlite' ? sql.sql`printf('%017d', ${unsigned})`
            : sql.sql`LPAD(CAST(${unsigned} AS ${textType}), 17, '0')`;
    };
    const factPredicates = [sql.sql`${field('accountId')} = ${accountId}`];
    const descriptionPredicates: Sql[] = [];
    if (query.population === 'public_eligible_personal') descriptionPredicates.push(sql.sql`${field('publicEligible')} = TRUE`);
    const dateRange = query.dateRange ?? {};
    const period = ({ startMs, endMs }: CountedDateRange) => [
        startMs === undefined ? sql.sql`TRUE` : sql.sql`${field('observedAt')} >= ${timestamp(startMs)}`,
        endMs === undefined ? sql.sql`TRUE` : sql.sql`${field('observedAt')} < ${timestamp(endMs)}`,
    ];
    const joined = (parts: readonly Sql[]) => sql.join([...parts], ' AND ');

    // Price aliases belong to the catalog. Inventory the dictionary before filtering by model.
    const modeledColumn = exactText(field('modelId'));
    const readText = (value: string | Uint8Array): string => typeof value === 'string' ? value : Buffer.from(value).toString('utf8');
    const filters = query.filters;
    const distinctModels = filters?.modelIds?.length
        ? await tx.$queryRaw<{ modelId: string | Uint8Array }[]>(sql.sql`
            SELECT DISTINCT ${modeledColumn} AS ${col('modelId')} FROM ${col('UsageCountedSource')} AS d
            WHERE ${descriptionField('accountId')} = ${accountId} AND ${field('modelId')} IS NOT NULL`)
        : [];
    const aliases = distinctModels.map(row => {
        const stored = readText(row.modelId);
        return { stored, canonical: canonicalUsageModelPriceId(stored) };
    }).filter(model => model.stored !== model.canonical);
    const modelExpression = aliases.length
        ? sql.sql`CASE ${modeledColumn} ${sql.join(aliases.map(model => sql.sql`WHEN ${exactText(sql.sql`${model.stored}`)} THEN ${exactText(sql.sql`${model.canonical}`)}`), ' ')} ELSE ${modeledColumn} END`
        : modeledColumn;

    function restrict(column: keyof UsageCountedRow, values: readonly string[] | undefined, expr = exactText(field(column))) {
        if (!values?.length) return;
        const selected = values.filter(value => value !== 'unknown');
        const arms = selected.length ? [sql.sql`${expr} IN (${sqlTextSetSubquery(dialect, selected, 'binary')})`] : [];
        if (values.includes('unknown')) arms.push(sql.sql`(${expr} IS NULL OR ${expr} = 'unknown')`);
        descriptionPredicates.push(sql.sql`(${sql.join(arms, ' OR ')})`);
    }
    if (filters?.sessionIds?.length) {
        factPredicates.push(sql.sql`${exactText(field('sessionId'))} IN (${sqlTextSetSubquery(dialect, filters.sessionIds, 'binary')})`);
    }
    restrict('agentId', filters?.agentIds?.map(normalizeBundledAgentRoutingId));
    restrict('modelId', filters?.modelIds?.map(model => canonicalUsageModelPriceId(model) ?? 'unknown'), modelExpression);
    restrict('projectKey', filters?.projectKeys);
    restrict('workspaceId', filters?.workspaceIds);
    restrict('machineId', filters?.machineIds);
    restrict('backendMode', filters?.backendModes);
    restrict('source', filters?.sources);
    restrict('execution', filters?.execution === undefined ? undefined : [filters.execution]);

    const scope = [...factPredicates, ...descriptionPredicates];
    const contributionsIn = (range: CountedDateRange) =>
        joined([...scope, ...period(range), sql.sql`${field('contributionId')} IS NOT NULL`]);
    const requiresDescription = descriptionPredicates.length > 0;
    const linked = sql.sql`(${field('reportedTotalId')} IS NOT NULL OR ${field('reportedTotalContributionIds')} IS NOT NULL)`;
    return { sql, col, field, mysql, dialect, textType, exactText, timestamp, epoch, counted,
        fromFacts: requiresDescription ? counted : fact, descriptionJoin, descriptionField,
        dateRange, contributions: contributionsIn(dateRange), contributionsIn, scope: joined(scope), readText, orderTime,
        linked: mysql ? sql.sql`(${linked} = 1)` : linked,
        unlinked: mysql ? sql.sql`(${linked} = 0)` : sql.sql`NOT ${linked}` };
}

// Bound counted fact transfers without limiting the requested history.
export const countedUsageReadPageRows = 2048;

export type CountedSelection = Awaited<ReturnType<typeof prepareCountedUsageSelection>>;
type GroupedRow = Record<string, unknown> & {
    id: string | Uint8Array;
    witness: string | Uint8Array | null;
    observedMs: bigint | number;
    lastMs: bigint | number;
    copied: bigint | number;
    shape: number | bigint;
    hasSession: number | bigint | null;
    modelChanges: number | bigint;
};

const accountingDayMs = 86_400_000;

export function countedTimeDemand(query: UsageAnalyticsQueryRequest, includeExecutionBuckets = false) {
    const timeline = hasUsageTimelineDemand(query);
    const publicTurns = query.population === 'public_eligible_personal';
    const bucketed = query.includeSeries || timeline || includeExecutionBuckets;
    // The compact accounting calendar emits dated hours even for a day-grid Activity request.
    const hourly = query.includeInsights || query.includeActivity
        || bucketed && query.granularity === 'hour';
    const width = hourly ? 3_600_000 : bucketed || publicTurns ? accountingDayMs : undefined;
    return { width, offsetMs: width === undefined ? 0 : query.timeZoneOffsetMinutes * 60_000, publicTurns };
}

type CountedTimeDemand = ReturnType<typeof countedTimeDemand>;
type CountedLine = { contribution: UsageAnalyticsContribution; count: number; hasSession: boolean; modelChanges: number; witness?: string; workLastAtMs?: number };
type CountedSummary = { descriptions: CountedLine[]; chart: UsageAnalyticsContribution[] };

function groupedProjection(selection: CountedSelection) {
    const { sql, col, field, exactText, epoch, textType, mysql, orderTime } = selection;
    const grouped = (name: string) => sql.sql`g.${col(name)}`;
    const as = (expr: Sql, name: string) => sql.sql`${expr} AS ${col(name)}`;
    const keys = (size: number) => sql.raw(Array.from({ length: size }, (_, i) => String(i + 1)).join(', '));
    const breakdown = exactText(sql.sql`CAST(${field('costBreakdown')} AS ${textType})`);
    // A positive raw amount can admit a cost fact and displace the tariff fallback.
    // Preserve that choice before summing amounts with the same nullness.
    const positiveCosts = sql.join(usageCountedPicoColumns.map((name, index) =>
        sql.sql`CASE WHEN ${field(name)} > 0 THEN ${1 << index} ELSE 0 END`), ' + ');
    const hasSession = sql.sql`CASE WHEN ${field('sessionId')} IS NULL THEN 0 ELSE 1 END`;
    const firstWitness = () => {
        const first = orderTime(field('observedAt'));
        const created = orderTime(field('createdAt'));
        const id = field('contributionId');
        return exactText(mysql ? sql.sql`CONCAT(${first}, ${created}, ${id})` : sql.sql`${first} || ${created} || ${id}`);
    };
    const bucket = ({ width, offsetMs }: CountedTimeDemand) => {
        if (selection.dialect === 'postgres') {
            const unit = width === 3_600_000 ? 'hour' : 'day';
            return sql.sql`date_trunc(${unit}, ${field('observedAt')} + make_interval(mins => ${offsetMs / 60_000}::integer))`;
        }
        const local = sql.sql`(${epoch(field('observedAt'))} + ${offsetMs})`;
        const remainder = sql.sql`((${local} % ${width}) + ${width}) % ${width}`;
        return sql.sql`${local} - (${remainder})`;
    };
    const amounts = (regroup: boolean, transfer: boolean, work: boolean, modelChanges: boolean) => {
        const read = regroup ? grouped : field;
        return sql.join([
            as(sql.sql`MIN(${exactText(read(regroup ? 'id' : 'contributionId'))})`, 'id'),
            as(work ? sql.sql`MIN(${regroup ? grouped('witness') : firstWitness()})` : sql.sql`NULL`, 'witness'),
            as(sql.sql`MIN(${read('observedAt')})`, 'observedAt'),
            as(sql.sql`MAX(${read('lastAt')})`, 'lastAt'),
            as(work ? sql.sql`MAX(${regroup ? grouped('workLastAt') : field('observedAt')})` : sql.sql`NULL`, 'workLastAt'),
            as(sql.sql`SUM(${read('events')})`, 'events'),
            as(sql.sql`SUM(${read('contributions')})`, 'contributions'),
            as(regroup ? sql.sql`SUM(${grouped('copied')})` : sql.sql`COUNT(*)`, 'copied'),
            as(modelChanges ? sql.sql`SUM(${read('modelChanges')})` : sql.sql`0`, 'modelChanges'),
            ...countedAmountSelections(selection, usageCountedAmountColumns, regroup ? 'regroup' : 'facts', read, transfer),
        ]);
    };
    const textColumn = (name: string) => {
        const value = field(name);
        return name === 'connectedAccount' ? exactText(sql.sql`CAST(${value} AS ${textType})`) : exactText(value);
    };
    const description = (compact: boolean) => descriptions.map(name =>
        as(!compact || chartColumns.has(name) ? textColumn(name) : sql.sql`NULL`, name));
    const sourceId = field('sourceId');
    const from = (range?: CountedDateRange) => sql.sql`${selection.fromFacts}
        WHERE ${range ? selection.contributionsIn(range) : selection.contributions} AND ${selection.unlinked}`;
    const joinDescription = sql.sql`${selection.descriptionJoin} = ${grouped('sourceId')}`;
    const dates = (work: boolean) => sql.sql`${as(epoch(grouped('observedAt')), 'observedMs')}, ${as(epoch(grouped('lastAt')), 'lastMs')},
        ${as(work ? epoch(grouped('workLastAt')) : sql.sql`NULL`, 'workLastMs')}`;
    const groupBy = (columns: Array<[string, Sql]>) => sql.join(columns.map(([name, expression]) => as(expression, name)));
    return { grouped, as, keys, breakdown, positiveCosts, hasSession, bucket, amounts, description, sourceId, from, joinDescription, dates, groupBy };
}

function toLine(selection: CountedSelection, row: GroupedRow): CountedLine {
    const string = (name: string) => row[name] == null ? null : selection.readText(row[name] as string | Uint8Array);
    const numeric = (name: string) => row[name] == null ? null : Number(row[name]);
    const parse = <T>(name: string): T | null => {
        const value = string(name);
        return value === null ? null : JSON.parse(value) as T;
    };
    const costBreakdown = parse<Record<string, number>>('costBreakdown');
    const observedAt = new Date(Number(row.observedMs));
    const witness = row.witness == null ? undefined : selection.readText(row.witness);
    const input: UsageCountedContributionRow = {
        contributionId: witness ? witness.slice(34) : selection.readText(row.id),
        observedAt, lastAt: new Date(Number(row.lastMs)),
        contextCreatedAt: null, contextOrderId: null, contextUsedTokens: null, contextWindowTokens: null,
        inputTokens: numeric('inputTokens'), outputTokens: numeric('outputTokens'), reasoningTokens: numeric('reasoningTokens'),
        cacheReadTokens: numeric('cacheReadTokens'), cacheWriteTokens: numeric('cacheWriteTokens'), totalTokens: numeric('totalTokens'),
        measuredTokens: numeric('measuredTokens'), categoryInputTokens: numeric('categoryInputTokens'),
        categoryOutputTokens: numeric('categoryOutputTokens'), categoryReasoningTokens: numeric('categoryReasoningTokens'),
        categoryCacheReadTokens: numeric('categoryCacheReadTokens'), categoryCacheWriteTokens: numeric('categoryCacheWriteTokens'),
        categoryTotalTokens: numeric('categoryTotalTokens'), longCacheWriteTokens: numeric('longCacheWriteTokens'),
        agentId: string('agentId'), modelId: string('modelId'), sessionId: string('sessionId'), turnId: string('turnId'),
        projectKey: string('projectKey'), workspaceId: string('workspaceId'), backendMode: string('backendMode'), source: string('source'),
        machineId: string('machineId') ?? (numeric('hasMachine') === 1 ? 'known' : null),
        providerId: string('providerId'), providerConnectionId: string('providerConnectionId'),
        providerAttribution: string('providerAttribution'), providerSource: string('providerSource'), connectedAccount: parse('connectedAccount'),
        billingContext: string('billingContext'), costSource: string('costSource'), currency: string('currency'),
        path: string('path') ?? 'unknown', execution: string('execution'), reportedTotalId: null, reportedTotalContributionIds: null,
        events: Number(row.events), contributions: Number(row.contributions),
        reportedPicoUsd: readCountedAmount(selection, row, 'reportedPicoUsd'),
        estimatedPicoUsd: readCountedAmount(selection, row, 'estimatedPicoUsd'),
        invoicePicoUsd: readCountedAmount(selection, row, 'invoicePicoUsd'),
        costBreakdown,
    };
    const contribution = fromUsageCountedContribution(input);
    if (!contribution) throw new Error('Expected counted contribution');
    if (costBreakdown && Number(row.copied) !== 1) {
        const count = { units: BigInt(row.copied), scale: 0 };
        const exact = Object.fromEntries(Object.entries(costBreakdown).map(([field, amount]) =>
            [field, multiplyUsageMoney(readUsageMoney(costBreakdown, field, amount), count)]));
        contribution.cost.breakdown = withUsageMoney(Object.fromEntries(Object.entries(exact).map(([field, amount]) =>
            [field, usageMoneyToNumber(amount)])), exact);
    }
    return { contribution, count: Number(row.copied), hasSession: Boolean(row.hasSession ?? contribution.sessionId),
        modelChanges: Number(row.modelChanges), witness, workLastAtMs: numeric('workLastMs') ?? undefined };
}

/** The description × time pass feeds disjoint no-time and compact chart projections. */
export async function readCountedUsage(tx: Tx, selection: CountedSelection,
    demand: { time?: CountedTimeDemand; description: boolean; hasSession: boolean; work: boolean; modelChanges: boolean },
    isReaderClosed?: () => boolean): Promise<CountedSummary> {
    const { sql, col, field, dialect } = selection;
    const projection = groupedProjection(selection);
    const { grouped, as, keys, breakdown, positiveCosts, amounts, description, sourceId, from, joinDescription, dates, groupBy } = projection;
    const { time } = demand;
    const timed = time?.width !== undefined;
    const publicTurns = time?.publicTurns === true;
    const compact = timed && !publicTurns;
    const firstKeys: Array<[string, Sql]> = [
        ['sourceId', sourceId], ['costBreakdown', breakdown], ['positiveCosts', positiveCosts],
    ];
    if (demand.hasSession && !publicTurns) firstKeys.push(['hasSession', projection.hasSession]);
    if (publicTurns) firstKeys.push(['sessionId', selection.exactText(field('sessionId'))], ['turnId', selection.exactText(field('turnId'))]);
    if (timed) firstKeys.push(['localBucket', projection.bucket(time)]);
    // With a native timestamp, group the time bucket first so a whole-period scan can use parallel sorting.
    const leafOrder = timed && dialect === 'postgres'
        ? sql.sql`${sql.raw(String(firstKeys.length))}, ${keys(firstKeys.length - 1)}`
        : keys(firstKeys.length);
    // Only the reusable leaf aggregate retains description × time. It does not carry any description text.
    const first = (range?: CountedDateRange) => sql.sql`SELECT ${groupBy(firstKeys)}, ${amounts(false, !compact, demand.work, demand.modelChanges)}
        FROM ${from(range)} GROUP BY ${leafOrder}`;
    const descriptionsFrom = (g: Sql) => sql.sql`SELECT 0 AS shape, ${sql.join(description(false))},
        g.*, ${dates(demand.work)}, ${as(sql.sql`NULL`, 'hasMachine')} FROM ${g} ${joinDescription}`;
    async function* readGroups(): AsyncGenerator<GroupedRow[]> {
        if (!compact) {
            yield await tx.$queryRaw<GroupedRow[]>(descriptionsFrom(sql.sql`(${first()}) AS g`));
            return;
        }
        const described = firstKeys.filter(([name]) => name !== 'localBucket').map(([name]) => [name, grouped(name)] as [string, Sql]);
        const bucketType = sql.raw(dialect === 'postgres' ? 'TIMESTAMP' : dialect === 'mysql' ? 'SIGNED' : 'BIGINT');
        const plain = sql.sql`SELECT ${groupBy(described)}, ${amounts(true, true, demand.work, demand.modelChanges)},
            ${as(sql.sql`CAST(NULL AS ${bucketType})`, 'localBucket')}
            FROM ${col('usageGroups')} AS g GROUP BY ${keys(described.length)}`;
        const chartDims = description(true);
        const chartKeys = descriptions.flatMap((name, index) => chartColumns.has(name) ? [index + 2] : []);
        // Match the description arm's column order. Redundant description fields do not become chart grouping keys.
        const chart = sql.sql`SELECT 1 AS shape, ${sql.join(chartDims)},
            ${as(sql.sql`NULL`, 'sourceId')}, ${as(grouped('costBreakdown'), 'costBreakdown')},
            ${as(grouped('positiveCosts'), 'positiveCosts')},
            ${demand.hasSession ? sql.sql`NULL AS ${col('hasSession')},` : sql.empty}
            ${amounts(true, true, false, false)}, ${as(grouped('localBucket'), 'localBucket')},
            ${as(selection.epoch(sql.sql`MIN(${grouped('observedAt')})`), 'observedMs')},
            ${as(selection.epoch(sql.sql`MAX(${grouped('lastAt')})`), 'lastMs')},
            ${as(sql.sql`NULL`, 'workLastMs')},
            ${as(sql.sql`MIN(CASE WHEN ${field('machineId')} IS NULL THEN 0 ELSE 1 END)`, 'hasMachine')}
            FROM ${col('usageGroups')} AS g ${joinDescription}
            GROUP BY ${sql.raw(chartKeys.join(', '))}, ${grouped('costBreakdown')}, ${grouped('positiveCosts')},
                ${grouped('localBucket')}, ${field('amountMask')}`;
        const materialized = dialect === 'postgres' ? sql.sql`MATERIALIZED` : sql.empty;
        const withGroups = (leaf: Sql) => sql.sql`WITH ${col('usageGroups')} AS ${materialized} (${leaf})`;
        const details = descriptionsFrom(sql.sql`(${plain}) AS g`);
        if (dialect !== 'sqlite') {
            const statement = sql.sql`${withGroups(first())}
                ${demand.description ? sql.sql`${details} UNION ALL` : sql.empty} ${chart}`;
            if (dialect === 'mysql') {
                yield await tx.$queryRaw<GroupedRow[]>(statement);
                return;
            }

            // Keep the plain SELECT's parallel plan and return fewer values to the driver.
            // Monetary amounts that need exact integer transport are already projected as text.
            const pages = await tx.$queryRaw<Array<{ payload: string }>>(sql.sql`
                SELECT json_agg(grouped)::text AS payload
                FROM (SELECT grouped, (row_number() OVER () - 1) / ${countedUsageReadPageRows} AS page
                    FROM (${statement}) AS grouped) AS pages
                GROUP BY page ORDER BY page`);
            for (const { payload } of pages) {
                await setImmediate();
                assertUsageReaderOpen(isReaderClosed);
                yield JSON.parse(payload) as GroupedRow[];
            }
            return;
        }

        // Preserve the full-period description rollup, including its order of floating-point sums.
        // A chart group belongs to one local day, so only chart reads can use independent ranges.
        if (demand.description) yield await tx.$queryRaw<GroupedRow[]>(sql.sql`${withGroups(first())} ${details}`);
        const observedAt = field('observedAt');
        const { startMs, endMs } = selection.dateRange;
        let start = startMs;
        let seekFrom = startMs;
        for (;;) {
            await setImmediate();
            assertUsageReaderOpen(isReaderClosed);
            if (start === undefined) {
                const [next] = await tx.$queryRaw<{ observedMs: number | bigint }[]>(sql.sql`
                    SELECT ${selection.epoch(observedAt)} AS ${col('observedMs')}
                    FROM ${from({ startMs: seekFrom, endMs })}
                    ORDER BY ${observedAt} LIMIT 1`);
                if (!next) return;
                start = Number(next.observedMs);
            }
            const localDayEnd = (Math.floor((start + time.offsetMs) / accountingDayMs) + 1) * accountingDayMs - time.offsetMs;
            const end = Math.min(localDayEnd, endMs ?? localDayEnd);
            // Give SQLite one index bound per side, already intersected with the request.
            const rows = await tx.$queryRaw<GroupedRow[]>(sql.sql`
                ${withGroups(first({ startMs: start, endMs: end }))} ${chart}`);
            if (rows.length) yield rows;
            if (end === endMs) return;
            // Keep populated days to one statement. Seek past gaps after an empty day.
            start = rows.length ? end : undefined;
            seekFrom = end;
        }
    }

    const result: CountedSummary = { descriptions: [], chart: [] };
    for await (const rows of readGroups()) {
        await completeUsageAnalyticsProjection(inUsageAnalyticsSlices(function* (shouldYield) {
            for (const raw of rows) {
                const line = toLine(selection, raw);
                if (Number(raw.shape) === 0) result.descriptions.push(line);
                else result.chart.push(line.contribution);
                if (shouldYield()) yield;
            }
        }), isReaderClosed);
    }
    result.descriptions.sort((left, right) => compareCountedContributions(left.contribution, right.contribution));
    result.chart.sort(compareCountedContributions);
    return result;
}

export function compareCountedContributions(left: UsageAnalyticsContribution, right: UsageAnalyticsContribution): number {
    return left.observedAtMs - right.observedAtMs || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

/** Extra monetary populations are only for Session cards and negotiated Work. */
export async function readCountedUsageSessions(tx: Tx, selection: CountedSelection, work: boolean,
    isReaderClosed?: () => boolean): Promise<CountedLine[]> {
    const { sql, field, exactText } = selection;
    const { keys, breakdown, positiveCosts, amounts, description, sourceId, from, joinDescription, dates, groupBy } = groupedProjection(selection);
    const groups: Array<[string, Sql]> = [
        ['sourceId', sourceId], ['costBreakdown', breakdown], ['positiveCosts', positiveCosts],
        ['sessionId', exactText(field('sessionId'))],
    ];
    if (work) groups.push(['turnId', exactText(field('turnId'))]);
    const sessionId = field('sessionId');
    const hasSession = selection.mysql ? sql.sql`(${sessionId} IS NOT NULL AND ${field('contributionId')} IS NOT NULL) = 1`
        : sql.sql`${sessionId} IS NOT NULL`;
    const rows = await tx.$queryRaw<GroupedRow[]>(sql.sql`
        SELECT 0 AS shape, ${sql.join(description(false))}, g.*, ${dates(work)}
        FROM (SELECT ${groupBy(groups)}, ${amounts(false, true, work, false)} FROM ${from()}
            AND ${hasSession} GROUP BY ${keys(groups.length)}) AS g ${joinDescription}`);
    return completeUsageAnalyticsProjection(inUsageAnalyticsSlices(function* (shouldYield) {
        const lines: CountedLine[] = [];
        for (const row of rows) {
            lines.push(toLine(selection, row));
            if (shouldYield()) yield;
        }
        return lines.sort((left, right) => compareCountedContributions(left.contribution, right.contribution));
    }), isReaderClosed);
}

export async function readCountedUsageLinked(tx: Tx, selection: CountedSelection, isReaderClosed?: () => boolean): Promise<CountedLine[]> {
    const { sql, field, fromFacts, contributions, linked } = selection;
    const ids = await tx.$queryRaw<{ id: number }[]>(sql.sql`SELECT ${field('id')} AS id FROM ${fromFacts} WHERE ${contributions} AND ${linked}`);
    assertUsageReaderOpen(isReaderClosed);
    const lines: CountedLine[] = [];
    // The prior report and its named members keep their exact, unique contribution identities.
    const time = (at: Date) => String(at.getTime() + 8640000000000000).padStart(17, '0');
    const linkedPageSize = 256;
    for (let start = 0; start < ids.length; start += linkedPageSize) {
        const rows = await tx.usageCounted.findMany({
            where: { id: { in: ids.slice(start, start + linkedPageSize).map(row => row.id) } }, include: { description: true },
        });
        for (const fact of rows) {
            const row = flattenUsageCountedRow(fact);
            const contribution = fromUsageCountedContribution(row);
            if (!contribution) continue;
            lines.push({ contribution, count: 1, hasSession: row.sessionId !== null, modelChanges: row.modelChanges,
                witness: time(row.observedAt) + time(row.createdAt) + contribution.id, workLastAtMs: contribution.observedAtMs });
        }
        assertUsageReaderOpen(isReaderClosed);
    }
    return lines.sort((left, right) => compareCountedContributions(left.contribution, right.contribution));
}

export function projectCountedWorkRows(lines: CountedLine[]): UsageAnalyticsContribution[] {
    return lines.sort((left, right) => {
        const a = left.witness ?? '';
        const b = right.witness ?? '';
        return a < b ? -1 : a > b ? 1 : 0;
    }).map(({ contribution, count, workLastAtMs }) => projectJoinedUsageWorkContribution(contribution, {
        count, lastAtMs: workLastAtMs ?? contribution.observedAtMs,
    }));
}

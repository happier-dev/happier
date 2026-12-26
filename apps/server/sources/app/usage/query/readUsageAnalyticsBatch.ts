import { nativeUsageCoverageKey, nativeUsageCoverageSourceParts, readCompleteNativeUsageCoverageKeys, readPartialNativeUsageSources, type PartialNativeUsageSource } from '../nativeUsageSourceCoverage';
import { getUsageAnalyticsQueryRequestKey, type UsageAnalyticsQueryBatchRequest, type UsageAnalyticsQueryBatchResponse, type UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { prepareUsageAnalyticsProjectionSteps, type UsageAnalyticsProjectionContext, type UsageAnalyticsSnapshot } from '../usageQueryService';
import { captureUsageModelPriceCatalog, resolveCapturedUsageModelPriceCatalog } from '../usageModelPriceCatalog';
import { getUsageMessageCountRangeKey, hasUsageMessageCountDemand, loadUsageBatchMessageCountsInTx } from './loadUsageMessageStatsForQuery';
import { createUsageAnalyticsReplayPreparation, prepareUsageAnalyticsSnapshot, projectUsageAnalyticsPopulationSteps,
    type UsageAnalyticsPopulation, type UsageAnalyticsReplayPreparation } from './projectUsageAnalyticsPopulation';
import { assertUsageReaderOpen, completeUsageAnalyticsProjection, projectUsageAnalyticsDemands } from './projectUsageAnalyticsDemands';
import { prepareUsageAnalyticsSummarySteps } from '@happier-dev/protocol/usage/usageSummary';
import { createUsageModelCostEstimator, priceUsageObservation } from '@happier-dev/protocol/usage/usageCostProjection';
import { readUsagePricingTokenCategories } from '@happier-dev/protocol/usage/usageTokenCategories';
import { projectScopedUsageContribution } from './buildUsageResultProjection';
import { prepareUsageAnalyticsBatchResultDelivery, type UsageContributionPageSource } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { setImmediate } from 'node:timers/promises';
import { inUsageAnalyticsSlices, usageQuerySliceMs } from './usageAnalyticsSlices';
import type { UsageQueryTiming } from './usageQueryTiming';
import { projectUsageCoverageEvidenceSteps } from './projectUsageCoverageEvidence';
import { loadAdmittedUsageEventBodies, loadBoundedUsageEventEvidence, loadLinkedUsageEventEvidence, loadRetainedLegacyUsageReports, loadUsageEventEvidenceForQuery, loadUsageEventsForQuery } from './loadUsageEventsForQuery';
import { createScopedUsageEvidenceRowNormalizer, readScopedUsageAccountingEvidence, type ScopedUsageEvidenceRow } from './scopedUsageEventRow';
import { matchesUsageFilters } from './usageQueryFilters';
import { usageAccountingSubjectIdentity } from './resolveScopedUsageContributions';
import { UsageHistory } from './usageHistory';
import { sweepUsageHistory, type UsageHistoryReads } from './sweepUsageHistory';
import type { NativeUsageCoverageFacts } from './projectUsageCoverageEvidence';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { decodePackedUsageAccountingRows, loadUsageAccountingRowsForQuery, readPackedUsageAccountingRows,
    type CapturedUsageAccountingRow } from './loadUsageAccountingRowsForQuery';
import type { CapturedUsageModelPriceCatalog } from '../usageModelPriceCatalog';

export interface UsageAnalyticsBatchSnapshot {
    snapshots: Map<string, UsageAnalyticsSnapshot>;
    priceCatalog: CapturedUsageModelPriceCatalog;
    history?: { rows: UsageHistory; native: NativeUsageCoverageFacts; populations: readonly string[] };
}

/** A query without a narrowing filter counts nearly every row of its period, so one read takes them whole. */
function needsEveryBodyInPeriod(query: UsageAnalyticsQueryRequest): boolean {
    return Object.entries(query.filters ?? {}).every(([key, value]) => key === 'execution' || value === undefined);
}

/** Output flags share a population; chart coordinates share a projection of it. */
export function getUsageAnalyticsPopulationKey(query: UsageAnalyticsQueryRequest): string {
    return JSON.stringify([query.dateRange, query.population ?? 'all_personal_history', query.filters, query.costMode ?? 'auto']);
}

function buildUsageAnalyticsProjectionKey(
    query: UsageAnalyticsQueryRequest,
    populationKey: string,
    requestKey: string,
): string {
    return JSON.stringify([populationKey, query.granularity, query.timeZoneOffsetMinutes,
        // Public population facts also consume the requested activity fields.
        query.population === 'public_eligible_personal' ? requestKey : undefined]);
}

export function getUsageAnalyticsProjectionKey(query: UsageAnalyticsQueryRequest): string {
    return buildUsageAnalyticsProjectionKey(
        query,
        getUsageAnalyticsPopulationKey(query),
        query.population === 'public_eligible_personal' ? getUsageAnalyticsQueryRequestKey(query) : "",
    );
}

type UsageBatchQueryKeys = Readonly<{
    requestKey: string;
    populationKey: string;
    projectionKey: string;
}>;

/** Per-invocation key table so canonical JSON serialization runs once per query object per batch call. */
function indexUsageBatchQueryKeys(queries: readonly UsageAnalyticsQueryRequest[]): Map<UsageAnalyticsQueryRequest, UsageBatchQueryKeys> {
    const keysByQuery = new Map<UsageAnalyticsQueryRequest, UsageBatchQueryKeys>();
    for (const query of queries) {
        if (keysByQuery.has(query)) continue;
        const requestKey = getUsageAnalyticsQueryRequestKey(query);
        const populationKey = getUsageAnalyticsPopulationKey(query);
        const projectionKey = buildUsageAnalyticsProjectionKey(query, populationKey, requestKey);
        keysByQuery.set(query, { requestKey, populationKey, projectionKey });
    }
    return keysByQuery;
}

/** Keep folded contribution facts and grouped coverage, releasing normalized history before pricing. */
function* prepareUsageBatchPopulation(snapshot: UsageAnalyticsSnapshot, query: UsageAnalyticsQueryRequest,
    prepareHistory?: UsageAnalyticsReplayPreparation, timing?: UsageQueryTiming): Generator<void, UsageAnalyticsPopulation, void> {
    const population = yield* inUsageAnalyticsSlices(shouldYield =>
        projectUsageAnalyticsPopulationSteps(snapshot, query, shouldYield, prepareHistory), timing, 'fold');
    const coverageEvidence = population.coverageEvidence ?? (yield* inUsageAnalyticsSlices(shouldYield => projectUsageCoverageEvidenceSteps(
        population.evidenceRows, query.dateRange, snapshot.nativeCoverage, query.filters, shouldYield), timing, 'fold'));
    return { ...population, coverageEvidence, evidenceRows: [] };
}

async function captureUsageBatchSupportInTx(tx: Tx, accountId: string, queries: readonly UsageAnalyticsQueryRequest[],
    priceCatalog: CapturedUsageModelPriceCatalog) {
    const counts = await loadUsageBatchMessageCountsInTx(tx, accountId, queries);
    return { priceCatalog, counts };
}

function assemblePostgresUsageBatch(accountId: string, captured: readonly CapturedUsageAccountingRow[],
    queries: readonly UsageAnalyticsQueryRequest[], support: Awaited<ReturnType<typeof captureUsageBatchSupportInTx>>,
    isReaderClosed?: () => boolean): UsageAnalyticsBatchSnapshot {
    if (isReaderClosed?.()) throw new Error('Usage reader closed');
    const rows: UsageAnalyticsSnapshot['rows'] = [];
    const rawEvidenceRows: NonNullable<UsageAnalyticsSnapshot['rawEvidenceRows']>[number][] = [];
    const legacyReports: UsageAnalyticsSnapshot['legacyReports'] = [];
    const completeKeys = new Set<string>();
    const partial: PartialNativeUsageSource[] = [];
    for (const row of captured) {
        if (row.captureKind === 'native_coverage') completeKeys.add(row.id);
        else if (row.captureKind === 'native_partial') partial.push(row.source);
        else if (row.captureKind === 'report') legacyReports.push({ id: row.id, sessionId: row.sessionId,
            key: row.reportKey, data: row.reportData, createdAt: row.createdAt, updatedAt: row.reportUpdatedAt });
        else {
            rawEvidenceRows.push(row);
            rows.push(row);
        }
    }
    const snapshots = new Map<string, UsageAnalyticsSnapshot>();
    for (const query of queries) snapshots.set(getUsageAnalyticsQueryRequestKey(query), {
        rows, rawEvidenceRows, legacyReports, nativeCoverage: { accountId, completeKeys, partial }, priceCatalog: support.priceCatalog,
        messageCountsBySession: hasUsageMessageCountDemand(query)
            ? support.counts.get(getUsageMessageCountRangeKey(query)) : undefined,
    });
    return { snapshots, priceCatalog: support.priceCatalog };
}

/** Accounting inputs are atomic in one PostgreSQL statement; CPU work holds no transaction. */
export async function captureUsageAnalyticsBatch(accountId: string, queries: readonly UsageAnalyticsQueryRequest[],
    isReaderClosed?: () => boolean, singles?: ReadonlySet<string>, sessions?: ReadonlySet<string>): Promise<UsageAnalyticsBatchSnapshot> {
    if (singles && queries.length) return captureUsageHistoryBatch(accountId, queries, singles, isReaderClosed, sessions);
    if (resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) !== 'postgres') {
        return inReadSnapshot(tx => captureUsageAnalyticsBatchInTx(tx, accountId, queries, isReaderClosed));
    }
    return capturePostgresUsageBatch(accountId, queries, captureUsageModelPriceCatalog(), isReaderClosed);
}

async function captureUsageHistoryBatch(accountId: string, queries: readonly UsageAnalyticsQueryRequest[], singles: ReadonlySet<string>,
    isReaderClosed?: () => boolean, sessions?: ReadonlySet<string>): Promise<UsageAnalyticsBatchSnapshot> {
    const groups = new Map<string, UsageAnalyticsQueryRequest[]>();
    for (const query of queries) {
        const key = getUsageAnalyticsPopulationKey(query);
        groups.set(key, [...groups.get(key) ?? [], query]);
    }
    const reads: UsageHistoryReads = read => inReadSnapshot(read, { singleStatementRead: true });
    const rows = new UsageHistory([...groups.values()].map(group => ({ query: group[0]!,
        timeZoneOffsetsMinutes: [...new Set(group.map(query => query.timeZoneOffsetMinutes))],
        single: group.some(query => singles.has(getUsageAnalyticsQueryRequestKey(query))),
        paged: sessions !== undefined,
        sessionEvidence: group.some(query => sessions?.has(getUsageAnalyticsQueryRequestKey(query))), modelOrder: group.some(query => query.includeInsights) })));
    const native = await sweepUsageHistory(reads, accountId, queries, rows, isReaderClosed);
    const priceCatalog = await captureUsageModelPriceCatalog();
    const counts = queries.some(hasUsageMessageCountDemand)
        ? await inReadSnapshot(tx => loadUsageBatchMessageCountsInTx(tx, accountId, queries))
        : new Map<string, NonNullable<UsageAnalyticsSnapshot['messageCountsBySession']>>();
    const snapshots = new Map(queries.map(query => [getUsageAnalyticsQueryRequestKey(query), { rows: [], legacyReports: [], nativeCoverage: native, priceCatalog,
        messageCountsBySession: hasUsageMessageCountDemand(query) ? counts.get(getUsageMessageCountRangeKey(query)) : undefined } satisfies UsageAnalyticsSnapshot]));
    return { snapshots, priceCatalog, history: { rows, native, populations: [...groups.keys()] } };
}

async function capturePostgresUsageBatch(accountId: string, queries: readonly UsageAnalyticsQueryRequest[],
    priceCapture: Promise<CapturedUsageModelPriceCatalog>, isReaderClosed?: () => boolean): Promise<UsageAnalyticsBatchSnapshot> {
    const [packed, priceCatalog, counts] = await Promise.all([
        queries.length ? inReadSnapshot(tx => readPackedUsageAccountingRows(tx, accountId, queries), { singleStatementRead: true }) : [],
        priceCapture,
        // Only publication/count demand needs a composing read snapshot.
        queries.some(hasUsageMessageCountDemand)
            ? inReadSnapshot(tx => loadUsageBatchMessageCountsInTx(tx, accountId, queries))
            : new Map<string, NonNullable<UsageAnalyticsSnapshot['messageCountsBySession']>>(),
    ]);
    // The statement and supporting snapshots have returned before any decode
    // slice yields, so a disconnected reader releases work without holding a connection.
    const captured = await completeUsageAnalyticsProjection(
        decodePackedUsageAccountingRows(packed, usageQuerySliceMs), isReaderClosed);
    return assemblePostgresUsageBatch(accountId, captured, queries, { priceCatalog, counts }, isReaderClosed);
}

/** Composing snapshot readers use the same accounting statement, without another admission path. */
export async function captureUsageAnalyticsBatchInTx(tx: Tx, accountId: string, queries: readonly UsageAnalyticsQueryRequest[],
    isReaderClosed?: () => boolean): Promise<UsageAnalyticsBatchSnapshot> {
    const priceCatalog = await captureUsageModelPriceCatalog(tx);
    if (queries.length === 0) return { snapshots: new Map<string, UsageAnalyticsSnapshot>(), priceCatalog };
    if (resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres') {
        const captured = await loadUsageAccountingRowsForQuery(tx, accountId, queries);
        const support = await captureUsageBatchSupportInTx(tx, accountId, queries, priceCatalog);
        return assemblePostgresUsageBatch(accountId, captured, queries, support, isReaderClosed);
    }
    const ends = queries.map(query => query.dateRange?.endMs);
    const endMs = ends.some(end => end === undefined) ? undefined
        : ends.reduce<number>((latest, end) => Math.max(latest, end ?? -Infinity), -Infinity);
    const range = { dateRange: endMs === undefined ? undefined : { endMs } };
    const bounds = queries.flatMap(query => query.dateRange?.startMs === undefined ? [] : [{
        startMs: query.dateRange.startMs, endMs: query.dateRange.endMs,
    }]);
    const allHistory = bounds.length !== queries.length;
    const normalizeEvidence = createScopedUsageEvidenceRowNormalizer();
    const events = allHistory
        ? { rows: await loadUsageEventsForQuery(tx, accountId, range) }
        : await loadBoundedUsageEventEvidence(tx, accountId, bounds, endMs, queries.some(needsEveryBodyInPeriod));
    const legacyReports = await loadRetainedLegacyUsageReports(tx, accountId, range);
    const support = await captureUsageBatchSupportInTx(tx, accountId, queries, priceCatalog);
    const { counts } = support;
    if (isReaderClosed?.()) throw new Error('Usage reader closed');
    let evidenceRows = ('rows' in events ? events.rows : events.evidence).map(row => normalizeEvidence(row));
    if ('evidence' in events) {
        const inWindow = (time: number) => bounds.some(({ startMs, endMs: end }) => startMs <= time && (end === undefined || time < end));
        const seeds = evidenceRows.filter(row => inWindow(row.observedAt.getTime()));
        const sessions = new Set(seeds.flatMap(row => row.sessionId === null ? [] : [row.sessionId]));
        const legacySessions = new Set(seeds.flatMap(row => row.sessionId !== null && row.source === 'legacy_usage_report' ? [row.sessionId] : []));
        for (const report of legacyReports) {
            if (report.sessionId !== null && inWindow(report.updatedAt.getTime())) legacySessions.add(report.sessionId);
        }
        for (const id of legacySessions) sessions.add(id);
        // The period with the latest start reaches the end of the read, so every row from there on is already captured.
        const latestStartMs = bounds.reduce((latest, { startMs }) => Math.max(latest, startMs), -Infinity);
        const history = (await loadLinkedUsageEventEvidence(tx, accountId, latestStartMs, [...sessions],
            sessionIds => ({ sessionId: { in: sessionIds } }))).map(row => normalizeEvidence(row));
        const needsNativeHistory = [...seeds, ...history.filter(row => row.sessionId !== null && legacySessions.has(row.sessionId))]
            .some(row => {
                const identity = usageAccountingSubjectIdentity(row);
                return identity[0] === 'native' || identity[0] === 'native-stream';
            });
        // Retained native identity can live inside a JSON string or JSON object.
        // Keep the existing exact reader for these subjects until the stored key can be sought.
        if (needsNativeHistory) {
            evidenceRows = (await loadUsageEventEvidenceForQuery(tx, accountId, range)).map(row => normalizeEvidence(row));
        } else {
            const orderedInstants = new Set<number>();
            for (const row of history) {
                if (!inWindow(row.observedAt.getTime()) && row.accountingEvidence.accounting?.path === 'runtime'
                    && row.accountingEvidence.accounting.runtimeEventOrder) orderedInstants.add(row.observedAt.getTime());
            }
            // Same-instant sibling streams may move the slots of admitted
            // observations even when those siblings have no token body to fold.
            const peers = await loadLinkedUsageEventEvidence(tx, accountId, endMs, [...orderedInstants].map(time => new Date(time)),
                times => ({ observedAt: { in: times } }));
            const candidates = new Map([...evidenceRows, ...history, ...peers.map(row => normalizeEvidence(row))]
                .map(row => [row.id, row]));
            evidenceRows = [...candidates.values()];
        }
    }
    const preparedPopulations = new Map<string, UsageAnalyticsSnapshot>();
    const selectedEventIds = new Set<string>();
    const populations = new Map<string, UsageAnalyticsQueryRequest>();
    for (const query of queries) {
        if (!allHistory || query.filters) populations.set(getUsageAnalyticsPopulationKey(query), query);
    }
    // Same replay admission for the body reads and the current source facts.
    const prepareHistory = createUsageAnalyticsReplayPreparation();
    for (const [populationKey, query] of populations) {
        const prepared = prepareUsageAnalyticsSnapshot({ rows: [], evidenceRows, legacyReports,
            priceCatalog, messageCountsBySession: undefined }, query, prepareHistory);
        preparedPopulations.set(populationKey, prepared);
        for (const id of prepared.replayContext!.selectedEventIds) selectedEventIds.add(id);
    }
    if (isReaderClosed?.()) throw new Error('Usage reader closed');
    const represented = new Map<string, string>();
    const admittedBodyIds: string[] = [];
    for (const row of evidenceRows) {
        const selected = selectedEventIds.has(row.id);
        // Only stored evidence can admit a body read. Legacy report rows are
        // synthesized from the captured reports when the population is folded.
        if (selected && !allHistory) admittedBodyIds.push(row.id);
        const { accounting, subject } = readScopedUsageAccountingEvidence(row);
        if (accounting?.path !== 'native' || !subject) continue;
        if (!selected && !queries.some(query =>
            (query.dateRange?.endMs === undefined || row.observedAt.getTime() < query.dateRange.endMs)
            && (query.dateRange?.startMs === undefined || row.observedAt.getTime() >= query.dateRange.startMs)
            && matchesUsageFilters(row, query.filters))) continue;
        const identity = JSON.stringify(nativeUsageCoverageSourceParts(subject));
        if (!represented.has(identity)) represented.set(identity, nativeUsageCoverageKey(accountId, subject));
    }
    const completeKeys = await readCompleteNativeUsageCoverageKeys(tx, accountId, new Set(represented.values()));
    const partial = await readPartialNativeUsageSources(tx, accountId);

    let rows: UsageAnalyticsSnapshot['rows'];
    if ('evidence' in events) rows = await loadAdmittedUsageEventBodies(tx, accountId, admittedBodyIds, events.bodies);
    else rows = events.rows;
    // SQL captures counts by Session; the committed accounting population
    // selects which Session counts contribute to each response.
    // Output variants of one population share the same body array/admission.
    for (const prepared of preparedPopulations.values()) {
        prepared.rows = rows.filter(row => prepared.replayContext!.selectedEventIds.has(row.id));
    }
    const snapshots = new Map<string, UsageAnalyticsSnapshot>();
    for (const query of queries) {
        const prepared = preparedPopulations.size > 0 ? preparedPopulations.get(getUsageAnalyticsPopulationKey(query)) : undefined;
        const messageCountsBySession = hasUsageMessageCountDemand(query)
            ? counts.get(getUsageMessageCountRangeKey(query)) : undefined;
        const requestKey = getUsageAnalyticsQueryRequestKey(query);
        snapshots.set(requestKey, {
            ...(prepared ?? { evidenceRows, legacyReports }),
            rows: prepared?.rows ?? rows,
            preparedQueryKey: prepared ? requestKey : undefined,
            priceCatalog, messageCountsBySession, nativeCoverage: { accountId, completeKeys, partial } });
    }
    return { snapshots, priceCatalog };
}

/** Admit each captured body before range fan-out, preserving the raw capture for its caller. */
async function admitUsageBatchMetadata(snapshot: Awaited<ReturnType<typeof captureUsageAnalyticsBatchInTx>>,
    queries: readonly UsageAnalyticsQueryRequest[], keysByQuery: ReadonlyMap<UsageAnalyticsQueryRequest, UsageBatchQueryKeys>,
    timing?: UsageQueryTiming, isReaderClosed?: () => boolean) {
    assertUsageReaderOpen(isReaderClosed);
    const normalizeEvidence = createScopedUsageEvidenceRowNormalizer();
    let sliceStartedAt = performance.now();
    // Body and evidence readers borrow one normalized copy of a captured event.
    const admittedBodies = new Map<object, UsageAnalyticsSnapshot['rows'][number]
        & Pick<ScopedUsageEvidenceRow, 'metadata' | 'accountingEvidence'>>();
    const inputs = new Map<UsageAnalyticsSnapshot['rows'], string[]>();
    for (const query of queries) {
        const key = keysByQuery.get(query)?.requestKey ?? getUsageAnalyticsQueryRequestKey(query);
        const captured = snapshot.snapshots.get(key);
        if (!captured) continue;
        const keys = inputs.get(captured.rows) ?? [];
        keys.push(key);
        inputs.set(captured.rows, keys);
    }
    for (const [rows, keys] of inputs) {
        const admitted: UsageAnalyticsSnapshot['rows'] = [];
        const evidenceById = snapshot.snapshots.get(keys[0]!)?.normalizedEvidenceById;
        for (const row of rows) {
            // The fold takes these facts from the evidence itself, so such a row needs no second copy.
            if (evidenceById?.has(row.id)) admitted.push(row);
            else {
                const body = normalizeEvidence(row);
                admitted.push(body);
                admittedBodies.set(row, body);
            }
            if (performance.now() - sliceStartedAt >= usageQuerySliceMs) {
                if (timing) timing.durations.fold += performance.now() - sliceStartedAt;
                await setImmediate();
                assertUsageReaderOpen(isReaderClosed);
                sliceStartedAt = performance.now();
            }
        }
        for (const key of keys) snapshot.snapshots.set(key, { ...snapshot.snapshots.get(key)!, rows: admitted });
    }
    const histories = new Map<NonNullable<UsageAnalyticsSnapshot['rawEvidenceRows']>, {
        evidenceRows: ScopedUsageEvidenceRow[]; normalizedEvidenceById: Map<string, ScopedUsageEvidenceRow>;
    }>();
    for (const captured of snapshot.snapshots.values()) {
        if (!captured.rawEvidenceRows) continue;
        let admitted = histories.get(captured.rawEvidenceRows);
        if (!admitted) {
            admitted = { evidenceRows: [], normalizedEvidenceById: new Map() };
            for (const row of captured.rawEvidenceRows) {
                const evidence = captured.normalizedEvidenceById?.get(row.id) ?? admittedBodies.get(row) ?? normalizeEvidence(row);
                admitted.evidenceRows.push(evidence);
                admitted.normalizedEvidenceById.set(evidence.id, evidence);
                if (performance.now() - sliceStartedAt >= usageQuerySliceMs) {
                    if (timing) timing.durations.fold += performance.now() - sliceStartedAt;
                    await setImmediate();
                    assertUsageReaderOpen(isReaderClosed);
                    sliceStartedAt = performance.now();
                }
            }
            histories.set(captured.rawEvidenceRows, admitted);
        }
        Object.assign(captured, admitted, { rawEvidenceRows: undefined });
    }
    if (timing) timing.durations.fold += performance.now() - sliceStartedAt;
}

/**
 * The incumbent accounting projector owns reconciliation, filters, prices and coverage.
 * Consume each population's captured inputs once its canonical accounting fold succeeds.
 */
function createUsageContributionPageSource(packed: NonNullable<UsageAnalyticsPopulation['detail']>,
    costMode: UsageAnalyticsPopulation['costMode'], priceCatalog: ReturnType<typeof resolveCapturedUsageModelPriceCatalog>): UsageContributionPageSource {
    return {
        length: packed.length,
        slice(start, end) {
            const estimate = createUsageModelCostEstimator(priceCatalog);
            const rows = [];
            for (let index = start; index < Math.min(end, packed.length); index += 1) {
                const row = projectScopedUsageContribution(packed.read(index).row);
                const categories = readUsagePricingTokenCategories(row);
                const { cost } = priceUsageObservation(row.cost, row.modelId, categories, priceCatalog, {},
                    costMode, estimate(row.modelId, categories));
                rows.push({ ...row, cost });
            }
            return rows;
        },
    };
}

export async function projectUsageAnalyticsBatch(snapshot: UsageAnalyticsBatchSnapshot,
    queries: readonly UsageAnalyticsQueryRequest[], includeContributions: boolean, prepareSummary = false,
    timing?: UsageQueryTiming,
    deliveryDemand?: Pick<UsageAnalyticsQueryBatchRequest, 'contributionQueries' | 'sessionQueries'>,
    isReaderClosed?: () => boolean, onProgress?: (batch: UsageAnalyticsQueryBatchResponse) => void,
    pageSources?: Map<string, UsageContributionPageSource>): Promise<UsageAnalyticsQueryBatchResponse> {
    const startedAt = performance.now();
    const keysByQuery = indexUsageBatchQueryKeys(queries);
    const requestKeyOf = (query: UsageAnalyticsQueryRequest) =>
        keysByQuery.get(query)?.requestKey ?? getUsageAnalyticsQueryRequestKey(query);
    await admitUsageBatchMetadata(snapshot, queries, keysByQuery, timing, isReaderClosed);
    const priceCatalog = resolveCapturedUsageModelPriceCatalog(snapshot.priceCatalog);
    const contributionQueries = deliveryDemand?.contributionQueries;
    const pricedDetail = contributionQueries && new Set(contributionQueries.map(requestKeyOf));
    const projectCompactResult = deliveryDemand && prepareUsageAnalyticsBatchResultDelivery(deliveryDemand);
    const sessions = new Set(deliveryDemand?.sessionQueries?.map(requestKeyOf));
    const canGroupPrices = (group: readonly UsageAnalyticsQueryRequest[]) => prepareSummary && pricedDetail !== undefined
        && (pageSources !== undefined || !group.some(query => pricedDetail.has(requestKeyOf(query))));
    // Output flags do not change the admitted accounting population. Share its
    // normalization/reconciliation/prices only within this committed batch.
    const populations = new Map<string, UsageAnalyticsPopulation>();
    if (snapshot.history) {
        const { rows, native, populations: keys } = snapshot.history;
        delete snapshot.history;
        const projected = await completeUsageAnalyticsProjection(inUsageAnalyticsSlices(shouldYield => rows.project(native, shouldYield), timing, 'fold'), isReaderClosed);
        projected.forEach((population, index) => populations.set(keys[index]!, population));
    }
    const demands = new Map<string, UsageAnalyticsQueryRequest[]>();
    const projectionContexts = new Map<string, UsageAnalyticsProjectionContext>();
    const captureKeysByPopulation = new Map<string, string[]>();
    for (const query of queries) {
        const { requestKey, populationKey, projectionKey: key } = keysByQuery.get(query)!;
        const captured = snapshot.snapshots.get(requestKey);
        if (captured) projectionContexts.set(requestKey, { messageCountsBySession: captured.messageCountsBySession });
        const captureKeys = captureKeysByPopulation.get(populationKey) ?? [];
        captureKeys.push(requestKey);
        captureKeysByPopulation.set(populationKey, captureKeys);
        const group = demands.get(key) ?? [];
        group.push(query);
        demands.set(key, group);
    }
    const prepareHistory = captureKeysByPopulation.size > 1 ? createUsageAnalyticsReplayPreparation() : undefined;
    const projections = new Map<string, Awaited<ReturnType<typeof projectUsageAnalyticsDemands>>>();
    const batch: UsageAnalyticsQueryBatchResponse = { v: 1,
        ...(queries.some(query => query.includePriceCatalog === true) ? { priceCatalog } : {}), results: [] };
    const updateProjectTiming = () => {
        if (timing) timing.durations.project = performance.now() - startedAt - timing.durations.fold - timing.durations.price;
    };
    for (const query of queries) {
        try {
            assertUsageReaderOpen(isReaderClosed);
            const { requestKey, populationKey: key, projectionKey: coordinate } = keysByQuery.get(query)!;
            const captured = projectionContexts.get(requestKey)!;
            let population = populations.get(key);
            if (!population) {
                population = await completeUsageAnalyticsProjection(prepareUsageBatchPopulation(snapshot.snapshots.get(requestKey)!, query, prepareHistory, timing), isReaderClosed);
                populations.set(key, population);
                // Later output demands borrow the folded population and message
                // counts; raw bodies and historical metadata are no longer inputs.
                for (const captureKey of captureKeysByPopulation.get(key)!) snapshot.snapshots.delete(captureKey);
                captureKeysByPopulation.delete(key);
                // Capture has committed. Let other requests settle their I/O
                // between these CPU phases, rather than starving open reads
                // until every population/output in the batch has completed.
                await setImmediate();
                assertUsageReaderOpen(isReaderClosed);
            }
            const admitted = population;
            const scalar = async (demand: UsageAnalyticsQueryRequest, owned: UsageAnalyticsProjectionContext) => {
                const { value, pricingPartitions } = await completeUsageAnalyticsProjection(prepareUsageAnalyticsProjectionSteps(owned, demand, priceCatalog, admitted, timing, canGroupPrices([demand]), includeContributions || prepareSummary), isReaderClosed);
                if (!prepareSummary) return value;
                const summary = await completeUsageAnalyticsProjection(inUsageAnalyticsSlices(shouldYield => prepareUsageAnalyticsSummarySteps(value, demand, pricingPartitions, shouldYield)), isReaderClosed);
                return { ...value, summary };
            };
            let project = projections.get(coordinate);
            if (!project) {
                const group = demands.get(coordinate)!;
                const shared = group.map(demand => projectionContexts.get(requestKeyOf(demand))!)
                    .find(candidate => candidate.messageCountsBySession !== undefined) ?? captured;
                try {
                    const union = await projectUsageAnalyticsDemands(shared, group, priceCatalog, admitted, prepareSummary, timing, canGroupPrices(group), isReaderClosed, includeContributions || prepareSummary);
                    project = async (demand, owned) => {
                        try {
                            return await union(demand, owned);
                        } catch {
                            assertUsageReaderOpen(isReaderClosed);
                            // Summary calendars are prepared lazily. Isolate
                            // their failures at the same per-demand boundary.
                            projections.set(coordinate, scalar);
                            return scalar(demand, owned);
                        }
                    };
                } catch {
                    assertUsageReaderOpen(isReaderClosed);
                    // Preserve the existing per-slice error contract when an
                    // optional section cannot project captured data. The same
                    // scalar owner isolates it; no reads or DB admission repeat.
                    project = scalar;
                }
                projections.set(coordinate, project);
                await setImmediate();
                assertUsageReaderOpen(isReaderClosed);
            }
            const value = await project(query, captured);
            const { priceCatalog: _catalog, contributions, ...facts } = value;
            const { detail: packed, costMode } = admitted;
            if (pageSources && packed && pricedDetail?.has(requestKey)) {
                pageSources.set(requestKey, createUsageContributionPageSource(packed, costMode, priceCatalog));
            }
            const sessionEvidence = packed && sessions.has(requestKey) ? admitted.sessionEvidence : undefined;
            const result = { query, value: includeContributions ? { ...facts, contributions } : facts };
            batch.results.push(projectCompactResult && pricedDetail && (packed || !pricedDetail.has(requestKey))
                ? projectCompactResult(result, undefined, sessionEvidence) : result);
        } catch {
            assertUsageReaderOpen(isReaderClosed);
            // A projection failure belongs to this slice; the shared database
            // acquisition has already succeeded and readable siblings survive.
            batch.results.push({ query, error: 'usage_query_failed' });
        }
        updateProjectTiming();
        onProgress?.(batch);
        await setImmediate();
    }
    updateProjectTiming();
    return batch;
}

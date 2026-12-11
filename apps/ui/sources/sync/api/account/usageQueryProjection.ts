import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { digest, hasPlatformDigest } from '@/platform/digest';
import { projectUsagePlanInsights } from '@happier-dev/protocol/usage/usagePlanInsights';
import { getUsageQueryKey, resolveUsageQueryPeriod, usageQueryNeedsContributionRows, usageQueryToAnalyticsRequest, type UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { createUsagePricingReuseResolver, resolveUsagePageAggregation, resolveUsageQuotaPageAggregation, resolveUsageQuotaSourceSnapshot, resolveUsageComparisonQuery, retainUsageQueryResultReferences, retainAccountingReferences, projectUsageAccountingSnapshotPrices,
    projectUsageAccountingSnapshotCalendar, type UsageAccountingSourceSnapshot, type UsageWorkSourceSnapshot,
    type UsageHowYouWorkSourceSnapshot, type UsagePoolSourceSnapshot, type UsageQueryBatchResult,
    type UsageQuerySourceState, type UsageQueryResultSlice, type UsageQuotaSourceSnapshot } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { projectUsageAnalyticsSummary } from '@happier-dev/protocol/usage/usageCost';
import { admitUsageCoachRemedies, applyUsageCoachPreferences } from '@happier-dev/protocol/usage/coach/evaluateUsageCoach';
import { readConnectedSubscriptionMonthlyPriceV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { isConnectedPresentationCatalogUsableV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationSchemasV1';
import { projectProviderAccountUsageEnteredPriceV1 } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { UsageCoachSuppressionStateV1 } from '@happier-dev/protocol/usage/coach/coachActions';
import type { McpServerCatalogSnapshotV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { readAccountSettingsForScope } from '@/sync/domains/state/accountSettingsPersistence';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { buildUsageCoachRemedies } from '@/sync/domains/usage/buildUsageCoachRemedies';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { projectUsageQueryWorkEvidence } from '@/sync/domains/usage/usageWorkEvidence';
import type { SessionInputEvidence } from './usageQuerySessionInputs';
import { projectUsageQueryProfileEvidence } from './usageQueryProfileEvidence';

export type HowYouWorkEvidenceSnapshot = Readonly<{
    query: UsageQuery; asOfMs?: number;
    sessions: readonly SessionInputEvidence['session'][];
    detail: ReturnType<typeof projectUsageQueryWorkEvidence>;
    errorCode?: string;
    updateRequired?: UsageHowYouWorkSourceSnapshot['updateRequired'];
}> & Pick<UsageHowYouWorkSourceSnapshot, 'sessionCoverage' | 'coachSessionCoverage'>;
export type HowYouWorkReadSnapshot = HowYouWorkEvidenceSnapshot
    | Readonly<{ query: UsageQuery; errorCode: string | undefined; detail?: undefined; sessions?: undefined }>;

export type OpenedQuotaRead = UsageQuotaSourceSnapshot & Readonly<{
    quotaByQuery?: ReadonlyMap<string, UsageQuotaSourceSnapshot>;
}>;

export type UsageQueryReprojection = (signal?: AbortSignal,
    allowance?: Readonly<{ quota: OpenedQuotaRead; nowMs: number; pools?: readonly UsagePoolSourceSnapshot[] }>) => UsageQueryBatchResult | Promise<UsageQueryBatchResult>;

const sha256 = (bytes: Uint8Array) => digest('SHA-256', bytes);

/** Presentation derived from the same admitted answer; never serialized with its source. */
export type PreparedUsageAccountingSnapshot = UsageAccountingSourceSnapshot & Readonly<{
    delivery?: {
        readonly input: NonNullable<UsageAccountingSourceSnapshot['value']>;
        projectedInput: NonNullable<UsageAccountingSourceSnapshot['value']>;
        value: NonNullable<UsageAccountingSourceSnapshot['value']>;
        readonly observationRange: UsageQueryResultSlice['accountingObservationRange'];
    };
}>;

function observedAccountingRange(value: UsageQueryResultSlice['accounting']): UsageQueryResultSlice['accountingObservationRange'] {
    if (!value?.contributions?.length) return undefined;
    let startMs = Infinity;
    let endMs = 0;
    for (const row of value.contributions) {
        startMs = Math.min(startMs, row.observedAtMs);
        endMs = Math.max(endMs, row.observedAtMs + 1);
    }
    return { startMs, endMs };
}

/** Keep the rich admitted input for private calculations, with its bounded public presentation facts. */
function prepareAccountingDelivery(snapshot: PreparedUsageAccountingSnapshot, nowMs: number): PreparedUsageAccountingSnapshot {
    if (usageQueryNeedsContributionRows(snapshot.query)) return snapshot;
    const projection = snapshot.priceProjection;
    const value = projection?.value ?? snapshot.value;
    if (!value || snapshot.delivery?.input === value) return snapshot;
    const compact = projectUsageAnalyticsSummary(value, usageQueryToAnalyticsRequest(snapshot.query, nowMs));
    const observationRange = projection?.observationRange ?? observedAccountingRange(projection?.input ?? value);
    const prepared = value.summary === compact.summary ? value : { ...value, summary: compact.summary };
    const delivery = { input: prepared, projectedInput: prepared, value: compact, observationRange };
    return projection ? { ...snapshot, delivery, priceProjection: { ...projection, value: prepared, observationRange } }
        : { ...snapshot, delivery, value: prepared };
}

/** Raw accounting is consumed above this boundary; only exports and real Work allocations publish it. */
function projectAccountingDelivery(slice: UsageQueryResultSlice, accounting: ReadonlyMap<string, PreparedUsageAccountingSnapshot>,
    previous: UsageQueryResultSlice | undefined, nowMs: number): UsageQueryResultSlice {
    const compact = (value: UsageQueryResultSlice['accounting'], query: UsageQuery) => {
        if (!value || slice.requestedQuery.includeContributions) return value;
        const delivery = accounting.get(getUsageQueryKey(query))?.delivery;
        if (!delivery) return projectUsageAnalyticsSummary(value, usageQueryToAnalyticsRequest(query, nowMs));
        // The canonical source-label projection can wrap the retained rich
        // input. Keep its compact output on this same admitted preparation.
        if (delivery.projectedInput !== value) {
            delivery.value = retainAccountingReferences(projectUsageAnalyticsSummary(value, usageQueryToAnalyticsRequest(query, nowMs)), delivery.value)!;
            delivery.projectedInput = value;
        }
        return delivery.value;
    };
    const snapshot = accounting.get(slice.key);
    // The accounting owner retained this exact admitted input after a failed read.
    // Keep its presentation witness too, but never carry it into a new answer.
    const retainedRange = snapshot?.value && snapshot.value === previous?.accounting ? previous.accountingObservationRange : undefined;
    const observationRange = slice.work || slice.requestedQuery.includeContributions ? undefined
        : snapshot?.priceProjection?.observationRange ?? (snapshot?.delivery?.input === snapshot?.value
            ? snapshot?.delivery?.observationRange : undefined) ?? observedAccountingRange(slice.accounting) ?? retainedRange;
    return { ...slice,
        ...(observationRange ? { accountingObservationRange: observationRange } : {}),
        ...(slice.accounting && !slice.work ? { accounting: compact(slice.accounting, slice.shownQuery) } : {}),
        ...(slice.comparison?.accounting ? { comparison: { ...slice.comparison,
            accounting: compact(slice.comparison.accounting, slice.comparison.query) } } : {}),
    };
}

type UsageQueryProjectionInput = Readonly<{
    coachSuppressions?: UsageCoachSuppressionStateV1;
    context: Readonly<{ accountLifetime: ServerAccountScopeLifetime }>;
    queries: readonly UsageQuery[];
    accountingNowMs: number;
    accounting: Map<string, PreparedUsageAccountingSnapshot>;
    /** Derived accounting stays with the Account's admitted answer across finite reads. */
    prepareAccounting(snapshot: PreparedUsageAccountingSnapshot,
        prepare: (snapshot: PreparedUsageAccountingSnapshot) => PreparedUsageAccountingSnapshot): PreparedUsageAccountingSnapshot;
    priorAccounting: ReadonlyMap<string, Readonly<{ value: UsageQueryBatchResult['results'][number]['accounting']; asOfMs: number | undefined }>>;
    calendarQueryKeys: ReadonlySet<string>;
    previous: UsageQueryBatchResult | undefined;
    admittedPrevious: UsageQueryBatchResult | undefined;
    work: readonly UsageWorkSourceSnapshot[];
    howYouWork: readonly HowYouWorkReadSnapshot[] | undefined;
    howYouWorkSourcesByQuery: ReadonlyMap<string, readonly UsageQuerySourceState[]>;
    settledHowYouWorkQueries: ReadonlySet<string>;
    evidenceQueries: readonly UsageQuery[];
    quota: OpenedQuotaRead;
    pools: readonly UsagePoolSourceSnapshot[];
    priorSlices: ReadonlyMap<string, UsageQueryBatchResult['results'][number]>;
    mcpCatalog: McpServerCatalogSnapshotV1 | undefined;
    sourceLocations: readonly Readonly<{ machineId: string; displayLocation: string }>[];
}>;

/** Overlay only the current entered-price fact; allowance/history admission is unchanged. */
export function projectUsageEnteredPrices(quota: OpenedQuotaRead, scope: ServerAccountScope, queries: readonly UsageQuery[]): OpenedQuotaRead {
    const presentation = getConnectedMetadataCatalog(scope).presentation;
    if (!isConnectedPresentationCatalogUsableV1(presentation)) return quota;
    const project = <T extends UsageQuotaSourceSnapshot>(snapshot: T): T => {
        if (!snapshot.value) return snapshot;
        const value = snapshot.value.map(read => {
            const current = read.current;
            if (!current || read.source.bindingKind !== 'account') return read;
            const enteredMonthlyPrice = readConnectedSubscriptionMonthlyPriceV1(presentation, read.source.ref) ?? undefined;
            if (sameStrictJsonValue(current.subscription?.enteredMonthlyPrice, enteredMonthlyPrice)) return read;
            return { ...read, current: projectProviderAccountUsageEnteredPriceV1(current, enteredMonthlyPrice) };
        });
        return value.every((read, index) => read === snapshot.value![index]) ? snapshot : { ...snapshot, value };
    };
    if (!quota.quotaByQuery) return project(quota);
    let updated: Map<string, UsageQuotaSourceSnapshot> | undefined;
    for (const query of queries) {
        const snapshot = resolveUsageQuotaSourceSnapshot({ quota, quotaByQuery: quota.quotaByQuery }, query);
        if (!snapshot) continue;
        const value = project(snapshot);
        if (value !== snapshot) (updated ??= new Map(quota.quotaByQuery)).set(getUsageQueryKey(query), value);
    }
    return updated ? { ...quota, quotaByQuery: updated } : quota;
}

type ProjectionSettings = NonNullable<Parameters<typeof resolveUsagePageAggregation>[0]['accountSettings']>;
type ProjectionInputs = Readonly<Record<string, unknown>>;
type RetainedSliceProjection = Readonly<{ inputs: ProjectionInputs; slice: UsageQueryResultSlice }>;
type ReadProjection = {
    lifetime: ServerAccountScopeLifetime;
    slices: Map<string, RetainedSliceProjection>;
    settings?: ProjectionSettings;
    pricingReuseFor?: ReturnType<typeof createUsagePricingReuseResolver>;
    locations?: UsageQueryProjectionInput['sourceLocations'];
    batch?: UsageQueryBatchResult;
};
// This is the finite read's existing mutable source collection, also captured by
// its reproject closure. Retention ends with that read, not a new Account cache.
const readProjections = new WeakMap<UsageQueryProjectionInput['accounting'], ReadProjection>();

/** Replacement fallback facts end at settlement; keep only the admitted projection. */
export function settleUsageQueryProjection(accounting: UsageQueryProjectionInput['accounting'], batch: UsageQueryBatchResult): void {
    const state = readProjections.get(accounting);
    if (!state) return;
    const slices = new Map(batch.results.map(slice => [slice.key, slice]));
    for (const [key, retained] of state.slices) {
        state.slices.set(key, { ...retained, inputs: { ...retained.inputs,
            previous: slices.get(key), prior: undefined, priorAccounting: undefined } });
    }
}

export function projectUsageQueryBatch(input: UsageQueryProjectionInput): UsageQueryBatchResult | Promise<UsageQueryBatchResult> {
    const { context, queries, accountingNowMs, accounting: liveAccounting, priorAccounting, calendarQueryKeys } = input;
    const retainedState = readProjections.get(liveAccounting);
    const state: ReadProjection = retainedState?.lifetime === context.accountLifetime ? retainedState
        : { lifetime: context.accountLifetime, slices: new Map() };
    if (state !== retainedState) readProjections.set(liveAccounting, state);
    const settingsState = readRegisteredStorageState();
    const openedSettings = readAccountSettingsForScope({ scope: context.accountLifetime.scope,
        focusedScope: settingsState?.settingsScope, focusedSettings: settingsState?.settings ?? settingsDefaults });
    const retainSetting = <T,>(value: T, prior: T): T => sameStrictJsonValue(value, prior) ? prior : value;
    const accountSettings: ProjectionSettings = {
        usageModelPriceOverridesV1: retainSetting(openedSettings.usageModelPriceOverridesV1, state.settings?.usageModelPriceOverridesV1),
        usageNightHoursV1: retainSetting(openedSettings.usageNightHoursV1, state.settings?.usageNightHoursV1),
        usageCoachPreferencesV1: retainSetting(openedSettings.usageCoachPreferencesV1, state.settings?.usageCoachPreferencesV1),
    };
    state.settings = accountSettings;
    // A finite publication can contain several accounting periods. Share the
    // pricing owner across those periods so each distinct model/token operand
    // is evaluated once, while each period still performs its own aggregation.
    const pricingReuseFor = state.pricingReuseFor ??= createUsagePricingReuseResolver();
    // Accounting reductions belong to the admitted A response, not each quota/selection publication.
    // The Account answer retains the prepared snapshot across finite reads.
    for (const [key, snapshot] of liveAccounting) {
        // Admit references at the existing producer snapshot, not only in
        // the published slice. Source labels/progress may replace wrappers
        // without changing the already admitted contribution population.
        const prepared = input.prepareAccounting(snapshot, retained => {
            const pricedSnapshot = projectUsageAccountingSnapshotPrices(retained, accountSettings.usageModelPriceOverridesV1,
                bundledUsageModelPriceCatalog, liveAccounting.values(), priorAccounting.get(key)?.value,
                () => retained.value ? pricingReuseFor(retained.value, accountSettings.usageModelPriceOverridesV1, retained.query.costBasis) : undefined);
            const priced = prepareAccountingDelivery(pricedSnapshot, accountingNowMs);
            return calendarQueryKeys.has(key) ? projectUsageAccountingSnapshotCalendar(priced, liveAccounting.values()) : priced;
        });
        liveAccounting.set(key, prepared);
    }
    // Keep the admitted operands together while native hashing yields to other sources.
    const accounting = new Map(liveAccounting);
    const locations = sameStrictJsonValue(state.locations, input.sourceLocations) ? state.locations : input.sourceLocations;
    state.locations = locations;
    const work = new Map(input.work.map(snapshot => [getUsageQueryKey(snapshot.query), snapshot]));
    const detail = new Map(input.howYouWork?.map(snapshot => [getUsageQueryKey(snapshot.query), snapshot]));
    const pools = new Map(input.pools.map(snapshot => [getUsageQueryKey(snapshot.query), snapshot.value]));
    const previous = new Map(input.previous?.results.map(slice => [slice.key, slice]));
    const inputsFor = (query: UsageQuery, key: string, slice: UsageQueryResultSlice | undefined): ProjectionInputs => {
        const snapshot = accounting.get(key);
        // The comparison owner chooses the actual witnessed window. Observe its
        // last output as well as the current requested comparison, without
        // deciding retention/rolling-window policy again here.
        const requestedComparison = resolveUsageComparisonQuery(query, snapshot?.period);
        const comparison = slice?.comparison;
        const oldComparison = previous.get(key)?.comparison;
        const coach = slice?.coach;
        const retained = state.slices.get(key)?.inputs;
        // Push readers may replace equal envelopes. Retain the complete equal
        // input without rebuilding its nested populations: this witness only
        // decides whether projection is needed, and is not a new data producer.
        return retainIfEqual(retained, { query, accounting: snapshot,
            requestedComparison: requestedComparison ? accounting.get(getUsageQueryKey(requestedComparison)) : undefined,
            comparison: comparison ? accounting.get(getUsageQueryKey(comparison.query)) : undefined,
            oldComparison: oldComparison ? accounting.get(getUsageQueryKey(oldComparison.query)) : undefined,
            priorAccounting: priorAccounting.get(key), calendar: calendarQueryKeys.has(key), previous: previous.get(key), prior: input.priorSlices.get(key),
            accountingNowMs, work: work.get(key), detail: detail.get(key), stages: input.howYouWorkSourcesByQuery.get(key),
            settled: input.settledHowYouWorkQueries.has(key),
            quota: query.includeQuota !== false ? resolveUsageQuotaSourceSnapshot({ quota: input.quota,
                quotaByQuery: input.quota.quotaByQuery }, query) : undefined,
            pools: query.includeQuota !== false ? pools.get(key) : undefined,
            mcpCatalog: query.includeCoach !== false ? input.mcpCatalog : undefined, locations,
            pricing: accountSettings.usageModelPriceOverridesV1, night: accountSettings.usageNightHoursV1,
            preferences: query.includeCoach !== false ? accountSettings.usageCoachPreferencesV1 : undefined,
            suppressions: query.includeCoach !== false ? input.coachSuppressions : undefined,
            // Snooze expiry remains owned by the canonical suppression
            // projector. Its unchanged result permits reuse without a timer.
            coach: coach && input.coachSuppressions && applyUsageCoachPreferences(coach, input.coachSuppressions, Date.now()) });

    };
    const queryKeys = queries.map(getUsageQueryKey);
    const dirty: UsageQuery[] = [];
    for (let index = 0; index < queries.length; index++) {
        const query = queries[index]!;
        const key = queryKeys[index]!;
        const retained = state.slices.get(key);
        // admittedPrevious is this read's own last output, used to reuse
        // calculations. Consuming it is not a change to an admitted source.
        if (!retained) {
            dirty.push(query);
            continue;
        }
        const inputs = inputsFor(query, key, retained.slice);
        if (Object.entries(inputs).some(([name, value]) => value !== retained.inputs[name])) {
            dirty.push(query);
        }
    }
    const projected = dirty.length ? projectChangedUsageQueryBatch({ ...input, accounting, queries: dirty }, accountSettings) : undefined;
    const retain = (projected: UsageQueryBatchResult | undefined) => {
        const changed = new Map(projected?.results.map(slice => [slice.key, slice]));
        const results = queries.map((_query, index) => {
            const key = queryKeys[index]!;
            return changed.get(key) ?? state.slices.get(key)!.slice;
        });
        const batch = retainUsageQueryResultReferences({ v: 1, results }, state.batch);
        for (let index = 0; index < queries.length; index++) {
            const query = queries[index]!;
            const key = queryKeys[index]!;
            const slice = batch.results[index]!;
            state.slices.set(key, { inputs: inputsFor(query, key, slice), slice });
        }
        state.batch = batch;
        return batch;
    };
    return projected instanceof Promise ? projected.then(retain) : retain(projected);
}

function projectChangedUsageQueryBatch(input: UsageQueryProjectionInput, accountSettings: ProjectionSettings): UsageQueryBatchResult | Promise<UsageQueryBatchResult> {
    const { context, queries, accountingNowMs, accounting, previous, admittedPrevious,
        work, howYouWork, howYouWorkSourcesByQuery, settledHowYouWorkQueries, evidenceQueries, quota, pools, priorSlices, mcpCatalog } = input;
    if (queries.every(query => !query.includeAccounting)) {
        return resolveUsageQuotaPageAggregation({ queries, previous: admittedPrevious, quota, quotaByQuery: quota.quotaByQuery, pools,
            sources: quota.sources, nowMs: accountingNowMs });
    }
    const sourceLocations = input.sourceLocations;
    // A rolling reread requests a new absolute window. While the old window
    // is displayed, keep its comparison's terminal failure even without facts.
    const witnessedComparison = previous?.results.flatMap(slice => {
        const comparison = slice.comparison;
        if (!comparison || accounting.has(getUsageQueryKey(comparison.query))) return [];
        const failed = comparison.source.status === 'error';
        if (!comparison.accounting && !failed) return [];
        const status: UsageAccountingSourceSnapshot['status'] = failed ? 'error'
            : accounting.get(slice.key)?.status === 'pending' ? 'pending' : 'stale';
        return [{ query: comparison.query, status,
            ...(comparison.accounting === undefined ? {} : { value: comparison.accounting }),
            ...(comparison.source.errorCode === undefined ? {} : { errorCode: comparison.source.errorCode }),
            ...(comparison.source.asOfMs === undefined ? {} : { asOfMs: comparison.source.asOfMs }) }];
    }) ?? [];
    // Aggregation retains rich operands; its previous input must be the rich
    // side of the exact delivery pair, including its current source labels.
    const restoreAccountingInput = (query: UsageQuery, value: UsageQueryResultSlice['accounting']) => {
        const delivery = accounting.get(getUsageQueryKey(query))?.delivery;
        return delivery && delivery.value === value ? delivery.projectedInput : value;
    };
    const restorePrevious = (batch: UsageQueryBatchResult | undefined) => batch && { ...batch, results: batch.results.map(slice => {
        const value = restoreAccountingInput(slice.shownQuery, slice.accounting);
        const comparison = slice.comparison;
        const compared = comparison && restoreAccountingInput(comparison.query, comparison.accounting);
        return value === slice.accounting && compared === comparison?.accounting ? slice : { ...slice,
            accounting: value, ...(comparison ? { comparison: { ...comparison, accounting: compared } } : {}) };
    }) };
    const batch = resolveUsagePageAggregation({ queries, normalizeAgentRoutingId: normalizeBundledAgentRoutingId,
        accounting: [...accounting.values(), ...witnessedComparison],
        previous: restorePrevious(previous), projectionPrevious: restorePrevious(admittedPrevious),
        sourceLocations,
        accountSettings,
        coachPreferences: input.coachSuppressions ? accountSettings.usageCoachPreferencesV1 : null,
        quota, quotaByQuery: quota.quotaByQuery, pools, work, howYouWork, nowMs: accountingNowMs,
        howYouWorkProgress: new Map(evidenceQueries.map(query => {
            const key = getUsageQueryKey(query);
            return [key, { pending: !settledHowYouWorkQueries.has(key), sources: howYouWorkSourcesByQuery.get(key) }];
        })),
        sources: quota.sources,
    }, bundledUsageModelPriceCatalog, hasPlatformDigest() ? sha256 : undefined);
    const present = (batch: UsageQueryBatchResult) => {
        const preferredDetails = applyCoachPreferences(batch, howYouWork ?? [], context.accountLifetime.scope, mcpCatalog, input.coachSuppressions, priorSlices);
        const preferred = { ...preferredDetails, results: preferredDetails.results.map(projectUsageQueryProfileEvidence) };
        return { ...preferred, results: preferred.results.map(rawSlice => {
            const slice = projectAccountingDelivery(rawSlice, accounting, priorSlices.get(rawSlice.key), accountingNowMs);
            const priorSources = priorSlices.get(slice.key)?.sources;
            if (!priorSources) return slice;
            return { ...slice, sources: slice.sources.map(source => {
                // Protocol owns the entire Work source while it retains an answer.
                if (source.status !== 'pending' || source.source === 'accounting' || source.source === 'work'
                    || source.source === 'how_you_work' || source.source.startsWith('how_you_work:')) return source;
                const prior = priorSources.find(candidate => candidate.source === source.source);
                // Keep the admitted observation's date and failure metadata while
                // reporting this source's admitted replacement as pending. Consumers
                // can retain its facts without mistaking them for the current read.
                if (prior?.status === 'error' || prior?.errorCode) return { ...prior, status: 'pending' as const };
                return source.asOfMs === undefined && prior?.asOfMs !== undefined
                    ? { ...source, asOfMs: prior.asOfMs } : source;
            }) };
        }) };
    };
    return batch instanceof Promise ? batch.then(present) : present(batch);
}

/** A failed Activity replacement retains its old window, independently of Accounting. */
export function projectRetainedUsageActivity(
    context: UsageQueryProjectionInput['context'], slice: UsageQueryResultSlice, prior: UsageQueryResultSlice,
    failureCode: string | undefined, replacement?: Readonly<{ snapshot: HowYouWorkReadSnapshot;
        phases: readonly UsageQuerySourceState[]; nowMs: number; suppressions: UsageCoachSuppressionStateV1 | undefined;
        work: UsageWorkSourceSnapshot | undefined }>,
): UsageQueryResultSlice {
    let answer = prior;
    if (replacement) {
        const { snapshot, phases, nowMs, suppressions, work } = replacement;
        const query = prior.requestedQuery;
        const state = readRegisteredStorageState();
        const scope = context.accountLifetime.scope;
        const accountSettings = readAccountSettingsForScope({ scope, focusedScope: state?.settingsScope,
            focusedSettings: state?.settings ?? settingsDefaults });
        const accounting = slice.sources.find(source => source.source === 'accounting');
        const quota = slice.sources.find(source => source.source === 'quota');
        const batch = resolveUsagePageAggregation({
            queries: [query], normalizeAgentRoutingId: normalizeBundledAgentRoutingId, nowMs, accountSettings,
            coachPreferences: suppressions ? accountSettings.usageCoachPreferencesV1 : null,
            accounting: [{ ...accounting, query, status: accounting?.status ?? 'unknown', value: slice.accounting,
                period: prior.howYouWork?.intervals?.period ?? resolveUsageQueryPeriod(prior.shownQuery, nowMs) }],
            quota: slice.quota && quota ? { ...quota, value: slice.quota } : undefined,
            work: work && [work], howYouWork: [snapshot],
            howYouWorkProgress: new Map([[prior.key, { pending: false, sources: phases }]]),
        }, bundledUsageModelPriceCatalog);
        answer = applyCoachPreferences(batch, [snapshot], scope, undefined, suppressions).results[0]!;
    }
    const isActivity = (source: UsageQuerySourceState) => source.source === 'how_you_work'
        || source.source === 'how_you_work:sessions' || source.source === 'how_you_work:transcripts';
    const sources = answer.sources.filter(isActivity).map(source => failureCode !== undefined && source.source === 'how_you_work'
        && answer.howYouWork?.detailStatus !== undefined && answer.howYouWork.detailStatus !== 'unknown'
        ? { ...source, status: 'stale' as const, errorCode: failureCode } : source);
    const recordedWeek = slice.planInsights?.recordedWeek;
    const planInsights = replacement && slice.planInsights && recordedWeek?.status === 'available'
        ? { ...slice.planInsights, recordedWeek: projectUsagePlanInsights({
            query: { ...slice.shownQuery, period: { startMs: recordedWeek.startMs, endMs: recordedWeek.endMs } },
            nowMs: Date.now(), accounting: slice.accounting, accountingAsOfMs: recordedWeek.asOfMs ?? undefined,
            howYouWork: answer.howYouWork,
        }).recordedWeek } : slice.planInsights;
    const result = { ...slice, howYouWork: answer.howYouWork,
        ...(replacement ? { coach: answer.coach, planInsights } : {}),
        sources: [...slice.sources.filter(source => !isActivity(source)), ...sources] };
    return projectUsageQueryProfileEvidence(result);
}

function applyCoachPreferences(batch: UsageQueryBatchResult, howYouWork: readonly HowYouWorkReadSnapshot[],
    scope: ServerAccountScope, mcpCatalog: McpServerCatalogSnapshotV1 | undefined,
    suppressions: UsageCoachSuppressionStateV1 | undefined, priorSlices?: ReadonlyMap<string, UsageQueryResultSlice>): UsageQueryBatchResult {
    const openedByQuery = new Map(howYouWork.map(snapshot => [getUsageQueryKey(snapshot.query), snapshot]));
    const nowMs = Date.now();
    const results = batch.results.map(slice => {
        const opened = openedByQuery.get(slice.key);
        if (!slice.coach) return slice;
        const previous = priorSlices?.get(slice.key)?.coach;
        // Accounting can publish before the separate dismissal read settles.
        // Retain only the already-suppressed answer for this exact query.
        if (!suppressions) return { ...slice, coach: previous };
        const proposals = !opened?.detail || opened.detail.status === 'unknown' ? [] : buildUsageCoachRemedies({ findings: slice.coach.findings.filter(finding => finding.remedy === null),
            composition: opened.detail.coach?.composition ?? [], sessions: opened.sessions,
            mcpUsage: opened.detail.coach?.detail?.mcpUsage ?? [], ...(mcpCatalog ? { mcpCatalog } : {}),
            serverId: scope.serverId, accountId: scope.accountId });
        const coach = proposals.length === 0 ? slice.coach : admitUsageCoachRemedies(slice.coach,
            [...(opened?.detail?.coach?.admittedRemedies ?? []), ...proposals]);
        // Retain the published Coach value after applying the UI remedies and preferences.
        const preferred = retainIfEqual(previous, applyUsageCoachPreferences(coach, suppressions, nowMs));
        return preferred === slice.coach ? slice : { ...slice, coach: preferred };
    });
    return results.every((slice, index) => slice === batch.results[index]) ? batch : { ...batch, results };
}

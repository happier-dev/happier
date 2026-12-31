import type { UsageCoachPreferencesV1 } from '../account/settings/usageCoachPreferencesV1.js';
import type { AccountSettings } from '../account/settings/accountSettings.js';
import type { NativeSha256 } from '../crypto/canonicalDigest.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { getUsageQueryKey, normalizeUsageQuery, resolveUsageQueryPeriod, usageQueryToAnalyticsRequest, usageQueryNeedsContributionRows, type UsageQuery } from '../inputs/usageQuery.js';
import { hasUsageAccountingCalendarDemand, type UsageAnalyticsQueryResponse } from './usageAnalyticsContracts.js';
import { projectUsageCostFactTotals } from './usageCostFactTotals.js';
import { allocateUsageOutcomes, resolveUsageMergedOutcomePeriod, summarizeUsageMergedOutcomes, summarizeUsageSessionToMerge, projectUsageWorkSummary, resolveUsageWorkOutcomeAdmissions, type UsageMergedOutcomeSummary, type UsageSessionStartFact, type UsageSessionToMerge, type UsageWorkEvidence } from './usageOutcomeAllocation.js';
import { hasUsagePullRequestRead, isUsageWorkReadFailureCode, projectUsagePublicWorkLenses, readUsageWorkSessionTurns } from './usageWorkSources.js';
import type { ScmBranchWorkEvidence } from '../scm/branches.js';
import type { ScmWorkEvidenceSessionResult } from '../scm/workEvidence.js';
import { resolveUsageHowYouWork, type UsageHowYouWorkDetailInput, type UsageSessionEvidenceCoverage } from './resolveUsageHowYouWork.js';
import type { UsageWorkIntervalsInput } from './usageWorkIntervals.js';
import type { ConnectedServiceQuotaGetResultV1 } from '../connect/providerAccountUsageHistorySchemasV1.js';
import { isConnectedServiceCredentialHealthStatusReconnectRequired, type ConnectedServiceCredentialHealthStatusV1 } from '../connect/connectedServiceSchemas.js';
import type { PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import type { AccountProfile } from '../account/profile.js';
import { isConnectedServiceQuotaObservationFresh, wasConnectedServiceQuotaObserved } from '../connect/quotaObservationTime.js';
import { evaluateUsageCoach, projectRetainedCoachConfiguration } from './coach/evaluateUsageCoach.js';
import { projectUsageCoachUnusedAllowance } from './coach/usageCoachUnusedAllowance.js';
import { createUsageCoachDigestSuggestion } from './coach/coachDigestSuggestion.js';
import { createUsagePricingReuse, projectUsageAnalyticsSummary, repriceUsageAnalyticsResponse, type UsagePricingReuse, type UsagePricingReuseSource } from './usageCostProjection.js';
import type { UsageModelPriceCatalog, UsageModelPriceOverridesV1 } from './usageModelPriceCatalog.js';
import { projectUsagePoolHeadline, projectUsageQuotaRefusals } from './usagePoolHeadline.js';
import { projectUsagePlanInsights } from './usagePlanInsights.js';
import { hasSameUsageQueryWorkEvidenceMembership, usageQueryNeedsSessionCandidates, type NormalizeUsageAgentRoutingId } from './usageWorkEvidence.js';
import { projectUsageAgentAccountingCalendar, resolveUsageAccountingCalendarPeriod, type UsageAgentAccountingCalendar } from './usageAgentCalendar.js';
import type { OperationUpdateRequiredV1 } from '../compat/operationUpdateRequiredV1.js';
import { readUsageAccountingSessionMembership } from './usageAccountingMembership.js';
import { resolveUsageBucketBounds } from './usageCalendar.js';
import { canRetainUsageReadFailure, hasUsageSharedQuotaSessionScope, readBoundedAccountingPeriod, readWitnessedUsageComparisonPeriod, resolveUsageAccountingAsOfMs, resolveUsageComparisonQuery,
  type UsagePoolSourceSnapshot, type UsageQueryBatchResult, type UsageQueryPoolSnapshot, type UsageQueryResultSlice,
  type UsageQuerySourceState, type UsageSharedQuota } from './projectUsageQueryDelivery.js';

export { canRetainUsageReadFailure, readUsageAuthorityRefusalCode, readUsageOldestAccountingObservation,
  resolveUsageAccountingAsOfMs, resolveUsageComparisonQuery, USAGE_QUERY_EVIDENCE_SECTIONS, UsageQueryBatchResultSchema, UsageQueryPoolSnapshotSchema,
  UsageQueryResultSliceSchema, UsageQuerySourceStateSchema, UsageQuerySourceStatusSchema } from './projectUsageQueryDelivery.js';
export type { UsagePoolSourceSnapshot, UsageQueryBatchResult, UsageQueryPoolSnapshot, UsageQueryResultSlice,
  UsageQuerySourceState, UsageSharedQuota } from './projectUsageQueryDelivery.js';
export { isUsageWorkReadFailureCode } from './usageWorkSources.js';
export { projectUsagePoolHeadline, projectUsagePoolRoster } from './usagePoolHeadline.js';
export { USAGE_POOLED_UNUSED_VALUE_UNAVAILABLE } from './usagePlanInsights.js';
export type { UsagePlanInsights } from './usagePlanInsights.js';

/** One finite accounting publication shares tariff operands across its periods. */
export function createUsagePricingReuseResolver() {
  const pricingReuses: Array<{ revision: string; overrides: UsageModelPriceOverridesV1;
    mode: UsageQuery['costBasis']; reuse: UsagePricingReuse }> = [];
  return (value: NonNullable<UsageAccountingSourceSnapshot['value']>, overrides: UsageModelPriceOverridesV1 | undefined,
    mode: UsageQuery['costBasis']) => {
    if (!value.priceCatalog) return undefined;
    const effectiveOverrides = overrides ?? {};
    // The catalog owner publishes `provenance.revision` as its content identity;
    // decoded responses may wrap equal catalog bytes in different objects.
    const revision = value.priceCatalog.provenance.revision;
    const existing = pricingReuses.find(candidate => candidate.revision === revision
      && candidate.mode === mode && sameStrictJsonValue(candidate.overrides, effectiveOverrides));
    if (existing) return existing.reuse;
    const reuse = createUsagePricingReuse(value.priceCatalog, effectiveOverrides, mode);
    pricingReuses.push({ revision, overrides: effectiveOverrides, mode, reuse });
    return reuse;
  };
}

type AdmittedUsageProjection<T> = Readonly<{ inputs: Readonly<Record<string, unknown>>; value: T }>;
type UsageWorkReadProjection = Readonly<{
  work: UsageQueryResultSlice['work'];
  summary: UsageQueryResultSlice['workSummary'];
  profileLenses: ReturnType<typeof projectUsagePublicWorkLenses>;
  checkoutFacts?: readonly UsageWorkCheckoutFact[];
  sessionStarts?: readonly UsageSessionStartFact[];
}>;
type UsagePageProjections = {
  accountingReadAtMs?: number;
  calendar: AdmittedUsageProjection<UsageAgentAccountingCalendar | undefined>;
  howYouWork: AdmittedUsageProjection<UsageQueryResultSlice['howYouWork']> & Readonly<{ period?: UsageWorkIntervalsInput['period'] }>;
  coach: AdmittedUsageProjection<UsageQueryResultSlice['coach']>;
  work: AdmittedUsageProjection<UsageWorkReadProjection>;
  mergedOutcomes: AdmittedUsageProjection<UsageQueryResultSlice['mergedOutcomes']>;
  sessionToMerge: AdmittedUsageProjection<UsageSessionToMerge | undefined>;
  planInsights: AdmittedUsageProjection<UsageQueryResultSlice['planInsights']>;
  costFactTotals: AdmittedUsageProjection<UsageQueryResultSlice['costFactTotals']>;
  comparisonCostFactTotals: AdmittedUsageProjection<UsageQueryResultSlice['costFactTotals']>;
};
// Carry admitted inputs beside their projection through the existing read's
// previous value. Symbols survive in-process source-wrapper spreads but never
// enter JSON, Action schemas or an independent cache/lifetime.
const usagePageProjections = Symbol('usagePageProjections');
type ProjectedUsageSlice = UsageQueryResultSlice & { [usagePageProjections]?: UsagePageProjections };

/** The admitted local read of the displayed accounting value. */
export function readUsageAccountingReadAtMs(slice: Pick<UsageQueryResultSlice, 'sources'>): number | undefined {
  return (slice as ProjectedUsageSlice)[usagePageProjections]?.accountingReadAtMs;
}

export type UsageWorkCheckoutFact = Readonly<{
  sessionId: string;
  changed: boolean;
  pendingBranch?: ScmWorkEvidenceSessionResult['pendingBranch'];
}>;

/** Private facts from the same in-process Work acquisition as the displayed slice. */
export function readUsageWorkCheckoutFacts(slice: UsageQueryResultSlice): readonly UsageWorkCheckoutFact[] | undefined {
  return slice.work ? (slice as ProjectedUsageSlice)[usagePageProjections]?.work.value.checkoutFacts : undefined;
}

/** Private elapsed time uses the admitted Work links and Home Session starts. */
export function readUsageSessionToMerge(slice: UsageQueryResultSlice): UsageSessionToMerge | undefined {
  return slice.work ? (slice as ProjectedUsageSlice)[usagePageProjections]?.sessionToMerge.value : undefined;
}

/** Shares and their legends read the admitted accounting cohort even when a sibling supplies private activity. */
export function readUsageAgentAccountingCalendar(slice: UsageQueryResultSlice): UsageAgentAccountingCalendar['projection'] | null {
  if (!slice.accounting) return null;
  const admitted = (slice as ProjectedUsageSlice)[usagePageProjections];
  if (admitted) return admitted.calendar.value?.projection ?? null;
  // A restored slice has no in-process projection metadata. Use the same accounting owner on its displayed range.
  const calendar = slice.howYouWork?.agentCalendar;
  return projectUsageAccountingSnapshotCalendar({ query: slice.shownQuery, status: 'available', value: slice.accounting },
    undefined, calendar?.period).agentCalendarAccounting?.projection ?? null;
}

function projectAdmittedUsageInputs<T>(previous: AdmittedUsageProjection<T> | undefined,
  inputs: Readonly<Record<string, unknown>>, project: () => T): AdmittedUsageProjection<T>;
function projectAdmittedUsageInputs<T>(previous: AdmittedUsageProjection<T> | undefined,
  inputs: Readonly<Record<string, unknown>>, project: () => T | Promise<T>): AdmittedUsageProjection<T> | Promise<AdmittedUsageProjection<T>>;
function projectAdmittedUsageInputs<T>(previous: AdmittedUsageProjection<T> | undefined,
  inputs: Readonly<Record<string, unknown>>, project: () => T | Promise<T>): AdmittedUsageProjection<T> | Promise<AdmittedUsageProjection<T>> {
  const keys = Object.keys(inputs);
  if (previous && keys.length === Object.keys(previous.inputs).length
    && keys.every(key => inputs[key] === previous.inputs[key])) return previous;
  const value = project();
  // Reconcile a changed admission once, never rebuild/compare unchanged trees
  // for another source's progress publication.
  const admit = (value: T) => ({ inputs, value: previous && sameStrictJsonValue(value, previous.value) ? previous.value : value });
  return value instanceof Promise ? value.then(admit) : admit(value);
}

function carryUsageProjectionInputs(value: UsageQueryResultSlice, source: UsageQueryResultSlice): UsageQueryResultSlice {
  const admitted = (source as ProjectedUsageSlice)[usagePageProjections];
  if (!admitted) return value;
  const withValue = <T>(projection: AdmittedUsageProjection<T>, value: T): AdmittedUsageProjection<T> =>
    projection.value === value ? projection : { ...projection, value };
  // Boundary reconciliation can retain an equal prior projection, and the UI
  // may have admitted remedies/preferences. Carry that actual admitted value.
  // Public profile delivery omits private members after deriving consented
  // facts. That omission must not erase their admitted calculation inputs.
  const projected: UsagePageProjections = { ...admitted,
    howYouWork: Object.prototype.hasOwnProperty.call(value, 'howYouWork')
      ? withValue(admitted.howYouWork, value.howYouWork) : admitted.howYouWork,
    coach: Object.prototype.hasOwnProperty.call(value, 'coach')
      ? withValue(admitted.coach, value.coach) : admitted.coach,
    work: Object.prototype.hasOwnProperty.call(value, 'work')
      && value.work !== admitted.work.value.work
      ? withValue(admitted.work, { ...admitted.work.value, work: value.work }) : admitted.work,
    mergedOutcomes: Object.prototype.hasOwnProperty.call(value, 'mergedOutcomes')
      ? withValue(admitted.mergedOutcomes, value.mergedOutcomes) : admitted.mergedOutcomes,
    planInsights: withValue(admitted.planInsights, value.planInsights), costFactTotals: withValue(admitted.costFactTotals, value.costFactTotals),
    comparisonCostFactTotals: withValue(admitted.comparisonCostFactTotals, value.comparison?.costFactTotals),
  };
  const current = (value as ProjectedUsageSlice)[usagePageProjections];
  if (current && current.accountingReadAtMs === admitted.accountingReadAtMs
    && current.work.value.checkoutFacts === projected.work.value.checkoutFacts
    && current.sessionToMerge.value === projected.sessionToMerge.value) {
    // A retained public slice must keep its identity even when a completed
    // reread refreshes its private projection basis. Memoize only that basis;
    // never replace or mutate any admitted public fact.
    Object.assign(current, projected);
    return value;
  }
  return { ...value, [usagePageProjections]: projected } as ProjectedUsageSlice;
}

/** Compare changed members once; already reconciled children need only identity checks. */
function retainUsageMembers<T extends object>(value: T, previous: T, reconciled: readonly (keyof T)[] = []): T {
  if (value === previous) return previous;
  const keys = Object.keys(value) as Array<keyof T>;
  let result = value;
  for (const key of keys) {
    if (!reconciled.includes(key) && value[key] !== previous[key]
      && sameStrictJsonValue(value[key], previous[key], { omitUndefinedObjectMembers: true })) {
      result = { ...result, [key]: previous[key] };
    }
  }
  // Demand projections may spell absent optional JSON members as undefined.
  // Their presence does not change the admitted accounting value.
  return keys.every(key => result[key] === previous[key])
    && (Object.keys(previous) as Array<keyof T>).every(key => result[key] === previous[key]) ? previous : result;
}

/** A changed private fact must not re-key the calendar, runs or interval lanes used by other bodies. */
function retainUsageHowYouWorkReferences(value: NonNullable<UsageQueryResultSlice['howYouWork']>,
  previous: UsageQueryResultSlice['howYouWork']): NonNullable<UsageQueryResultSlice['howYouWork']> {
  if (!previous || value === previous) return value;
  const intervals = value.intervals && previous.intervals ? retainUsageMembers(value.intervals, previous.intervals) : value.intervals;
  const agentCalendar = value.agentCalendar && previous.agentCalendar
    ? retainUsageMembers(value.agentCalendar, previous.agentCalendar) : value.agentCalendar;
  return retainUsageMembers({ ...value, intervals, agentCalendar }, previous, ['intervals', 'agentCalendar']);
}

const accountingSourceLocationProjections = new WeakMap<UsageAnalyticsQueryResponse, {
  locations: UsagePageAggregationInput['sourceLocations']; value: UsageAnalyticsQueryResponse;
}>();

export function retainAccountingReferences(value: UsageAnalyticsQueryResponse | undefined,
  previous: UsageAnalyticsQueryResponse | undefined): UsageAnalyticsQueryResponse | undefined {
  if (!value || !previous || value === previous) return value;
  if (value.priceCatalog && previous.priceCatalog && value.priceCatalog !== previous.priceCatalog) {
    value = { ...value, priceCatalog: retainUsageMembers(value.priceCatalog, previous.priceCatalog) };
  }
  if (value.coverage && previous.coverage && value.coverage !== previous.coverage) {
    value = { ...value, coverage: retainUsageMembers(value.coverage, previous.coverage) };
  }
  if (value.contributions && previous.contributions && value.contributions !== previous.contributions) {
    // IDs locate candidates, not immutable facts: corrections can retain an ID.
    const prior = new Map(previous.contributions.map(row => [row.id, row]));
    const rows = value.contributions.map(row => {
      const retained = prior.get(row.id);
      return retained && (row === retained || sameStrictJsonValue(row, retained)) ? retained : row;
    });
    const contributions = rows.length === previous.contributions.length
      && rows.every((row, index) => row === previous.contributions![index]) ? previous.contributions : rows;
    value = { ...value, contributions };
  }
  return retainUsageMembers(value, previous, ['priceCatalog', 'coverage', 'contributions']);
}

/** Reuse semantically unchanged validated slices from the caller's same-authority prior value. */
export function retainUsageQueryResultReferences(current: UsageQueryBatchResult,
  previous: UsageQueryBatchResult | undefined, settled?: UsageQueryBatchResult): UsageQueryBatchResult {
  if (!previous || current === previous) return current;
  const prior = new Map(previous.results.map(slice => [slice.key, slice]));
  const original = new Map(settled?.results.map(slice => [slice.key, slice]));
  const results = current.results.map(slice => {
    const retained = prior.get(slice.key);
    if (!retained || slice === retained) return slice;
    // Source progress replaces the slice, not its unchanged accounting. Mounted
    // consumers key their existing price/ranking projections by these facts.
    let reconciled = slice;
    // Coverage can repeat a source name. Match the complete admitted state,
    // rather than treating its name as an immutable or unique source fact.
    if (slice.sources !== retained.sources) {
      // Primitive fields narrow candidates; complete state still decides reuse.
      const sourceBucketKey = (source: UsageQuerySourceState) => JSON.stringify([
        source.source, source.status, source.asOfMs, source.errorCode,
      ]);
      const priorSources = new Map<string, UsageQuerySourceState[]>();
      for (const source of retained.sources) {
        const key = sourceBucketKey(source);
        const rows = priorSources.get(key) ?? [];
        rows.push(source);
        priorSources.set(key, rows);
      }
      const rows = slice.sources.map((source, index) => {
        const matches = (previous: UsageQuerySourceState | undefined) => previous !== undefined && (previous === source
          || sameStrictJsonValue(source, previous, { omitUndefinedObjectMembers: true }));
        // Source-only progress preserves coverage order. Admit that complete
        // fact once before searching repeated names for a reordered match.
        const atIndex = retained.sources[index];
        return matches(atIndex) ? atIndex! : priorSources.get(sourceBucketKey(source))?.find(matches) ?? source;
      });
      const sources = rows.length === retained.sources.length && rows.every((row, index) => row === retained.sources[index])
        ? retained.sources : rows;
      reconciled = { ...reconciled, sources };
    }
    const accounting = retainAccountingReferences(slice.accounting, retained.accounting);
    if (accounting !== slice.accounting) {
      reconciled = { ...reconciled, accounting };
    }
    if (slice.comparison?.accounting && retained.comparison?.accounting
      && getUsageQueryKey(slice.comparison.query) === getUsageQueryKey(retained.comparison.query)) {
      const accounting = retainAccountingReferences(slice.comparison.accounting, retained.comparison.accounting);
      reconciled = { ...reconciled, comparison: retainUsageMembers({ ...slice.comparison, accounting }, retained.comparison, ['accounting']) };
    }
    // A source wrapper can share a refreshed private basis while retaining its
    // older public identity. Only skip facts reconciled against that identity;
    // divergent and wire-only facts still need ordinary member admission.
    const retainedProjections = (retained as ProjectedUsageSlice)[usagePageProjections];
    const projectedKeys: (keyof UsageQueryResultSlice)[] = (slice as ProjectedUsageSlice)[usagePageProjections] && retainedProjections
      ? (['work', 'mergedOutcomes', 'howYouWork', 'coach', 'planInsights', 'costFactTotals'] as const)
        .filter(key => (key === 'work' ? retainedProjections.work.value.work : retainedProjections[key].value) === retained[key]) : [];
    const result = retainUsageMembers(reconciled, retained, ['accounting', 'sources', ...projectedKeys, ...(slice.comparison?.accounting && retained.comparison?.accounting
      && getUsageQueryKey(slice.comparison.query) === getUsageQueryKey(retained.comparison.query) ? ['comparison' as const] : [])]);
    const baseline = original.get(slice.key);
    if (!baseline || result === retained) return carryUsageProjectionInputs(result, slice);
    // A changed sibling prevents whole-Resource digest reuse. Restore this
    // slice's settled identity from canonical accounting references and its
    // other members, never a recursive whole-slice comparison.
    const comparison = result.comparison && baseline.comparison
      ? retainUsageMembers(result.comparison, baseline.comparison, ['accounting']) : result.comparison;
    return carryUsageProjectionInputs(retainUsageMembers(comparison === result.comparison ? result : { ...result, comparison }, baseline,
      ['accounting', 'comparison', ...projectedKeys.filter(key => baseline[key] === retained[key])]), slice);
  });
  if (results.length === previous.results.length
    && results.every((slice, index) => slice === previous.results[index])) return previous;
  if (results.every((slice, index) => slice === current.results[index])) return current;
  return { ...current, results };
}

export type UsageAccountingSourceSnapshot = Readonly<{
  query: UsageQuery;
  /** Captured once by the read planner, including failed/pending reads. */
  period?: ReturnType<typeof resolveUsageQueryPeriod>;
  value?: UsageAnalyticsQueryResponse;
  status: UsageQuerySourceState['status'];
  asOfMs?: number;
  /** Successful Account acquisition of the value, carried locally across retained reads. */
  readAtMs?: number;
  errorCode?: string;
  details?: UsageQuerySourceState['details'];
  failureCause?: UsageQuerySourceState['failureCause'];
  /** Same-read derived value held by the existing accounting snapshot owner; never serialized. */
  priceProjection?: Readonly<{
    input: UsageAnalyticsQueryResponse;
    overrides: UsageModelPriceOverridesV1 | undefined;
    costBasis: UsageQuery['costBasis'];
    value: UsageAnalyticsQueryResponse;
    /** Local presentation witness held with this already admitted price projection. */
    observationRange?: UsageQueryResultSlice['accountingObservationRange'];
  }>;
  /** Accounting-only calendar for this admitted response and numeric query basis; never serialized. */
  agentCalendarAccounting?: UsageAgentAccountingCalendar;
}>;

/** Admit prices and stable references once in the existing read snapshot, before source publications. */
export function projectUsageAccountingSnapshotPrices(snapshot: UsageAccountingSourceSnapshot,
  overrides: UsageModelPriceOverridesV1 | undefined,
  fallbackCatalog: UsageModelPriceCatalog,
  siblings?: Iterable<UsageAccountingSourceSnapshot>,
  previous?: UsageAnalyticsQueryResponse,
  reuse?: UsagePricingReuseSource): UsageAccountingSourceSnapshot {
  const value = snapshot.value;
  if (snapshot.query.population === 'public_eligible_personal') return snapshot.priceProjection
    ? { ...snapshot, priceProjection: undefined } : snapshot;
  if (!value) return snapshot.priceProjection ? { ...snapshot, priceProjection: undefined } : snapshot;
  // Keep the Home's computed prices even if another demand in the batch
  // consumes a tariff or a private edit is replacing this tariff-free demand.
  const serverPricesOnly = snapshot.query.includePriceCatalog === false && value.costFacts !== undefined;
  if (serverPricesOnly || !value.priceCatalog && overrides === undefined) {
    let serverPrices = value;
    if (serverPricesOnly && value.priceCatalog) {
      const { priceCatalog: _catalog, ...facts } = value;
      serverPrices = facts;
    }
    const admitted = retainAccountingReferences(serverPrices, previous);
    return admitted === value && !snapshot.priceProjection ? snapshot : { ...snapshot, value: admitted, priceProjection: undefined };
  }
  const retained = snapshot.priceProjection;
  if (retained?.input === value && retained.costBasis === snapshot.query.costBasis && sameStrictJsonValue(retained.overrides, overrides)) return snapshot;
  const needsRows = usageQueryNeedsContributionRows(snapshot.query);
  // Evidence flags can share one admitted accounting response. Reuse that
  // response's projection already held by a sibling in this same read, rather
  // than repricing and retaining the complete contribution population again.
  for (const sibling of siblings ?? []) {
    const projection = sibling.priceProjection;
    if (projection?.input === value && projection.costBasis === snapshot.query.costBasis
      && (projection.value.contributions !== undefined) === (needsRows && value.contributions !== undefined)
      && sameStrictJsonValue(projection.overrides, overrides)) {
      const admitted = retainAccountingReferences(projection.value, previous)!;
      return { ...snapshot, priceProjection: admitted === projection.value ? projection : { ...projection, value: admitted } };
    }
  }
  const priced = repriceUsageAnalyticsResponse(value, value.priceCatalog ?? fallbackCatalog, overrides, snapshot.query.costBasis, undefined, reuse);
  const projected = priced.contributions && !needsRows ? projectUsageAnalyticsSummary(priced,
    usageQueryToAnalyticsRequest(snapshot.query, snapshot.period?.endMs ?? value.coverage?.range.endMs)) : priced;
  return { ...snapshot, priceProjection: { input: value, overrides, costBasis: snapshot.query.costBasis,
    value: retainAccountingReferences(projected, previous)! } };
}

/** Carry the admitted accounting reduction through this read's independent source publications. */
export function projectUsageAccountingSnapshotCalendar(snapshot: UsageAccountingSourceSnapshot,
  siblings?: Iterable<UsageAccountingSourceSnapshot>,
  witnessedPeriod?: Readonly<{ startMs: number; endMs: number }>): UsageAccountingSourceSnapshot {
  const query = snapshot.query;
  const value = snapshot.priceProjection && snapshot.priceProjection.input === snapshot.value
    && snapshot.priceProjection.costBasis === query.costBasis ? snapshot.priceProjection.value : snapshot.value;
  const range = witnessedPeriod ?? ('relative' in query.period ? readBoundedAccountingPeriod(value) ?? snapshot.period : snapshot.period ?? query.period);
  if (!value || !query.includeAccounting || !hasUsageAccountingCalendarDemand(query)
    || !canRetainUsageReadFailure(snapshot.errorCode) || range?.endMs === undefined) return snapshot.agentCalendarAccounting
    ? { ...snapshot, agentCalendarAccounting: undefined } : snapshot;
  const period = resolveUsageAccountingCalendarPeriod({ accounting: value, timeZoneOffsetMinutes: query.timeZoneOffsetMinutes,
    period: { startMs: resolveUsageQueryPeriod(query, range.endMs).startMs === undefined ? undefined : range.startMs, endMs: range.endMs } });
  if (period.endMs < period.startMs) return snapshot.agentCalendarAccounting ? { ...snapshot, agentCalendarAccounting: undefined } : snapshot;
  const matches = (projection: UsageAgentAccountingCalendar | undefined) => projection?.accounting === value
    && projection.period.startMs === period.startMs && projection.period.endMs === period.endMs
    && projection.timeZoneOffsetMinutes === query.timeZoneOffsetMinutes && projection.costMode === query.costBasis;
  if (matches(snapshot.agentCalendarAccounting)) return snapshot;
  for (const sibling of siblings ?? []) {
    if (matches(sibling.agentCalendarAccounting)) return { ...snapshot, agentCalendarAccounting: sibling.agentCalendarAccounting };
  }
  return { ...snapshot, agentCalendarAccounting: projectUsageAgentAccountingCalendar({ accounting: value, period,
    timeZoneOffsetMinutes: query.timeZoneOffsetMinutes, costMode: query.costBasis }) };
}

/** Display currentness has no Machine/path dimension; preserve each distinct status. */
function projectUsageAccountingSourceStates(value: UsageAnalyticsQueryResponse | undefined): UsageQuerySourceState[] {
  const states = new Map<string, UsageQuerySourceState>();
  for (const source of value?.coverage?.sources ?? []) {
    const key = JSON.stringify([source.source, source.status]);
    const previous = states.get(key);
    if (!previous || source.asOfMs !== undefined && (previous.asOfMs === undefined || source.asOfMs > previous.asOfMs)) {
      states.set(key, { source: source.source, status: source.status,
        ...(source.asOfMs === undefined ? {} : { asOfMs: source.asOfMs }) });
    }
  }
  return [...states.values()];
}

export type UsageWorkSourceSnapshot = Readonly<{
  query: UsageQuery;
  evidence?: readonly UsageWorkEvidence[];
  branchEvidence?: readonly ScmBranchWorkEvidence[];
  pullRequestReadSessions?: readonly string[];
  checkoutFacts?: readonly UsageWorkCheckoutFact[];
  sessionStarts?: readonly UsageSessionStartFact[];
  status: UsageQuerySourceState['status'];
  asOfMs?: number;
  errorCode?: string;
  updateRequired?: OperationUpdateRequiredV1;
  unreadSessions?: UsageQuerySourceState['unreadSessions'];
  /** During acquisition, only Sessions without a replacement can lend old witnesses. */
  retainWorkSessionIds?: readonly string[];
  /** Local acquisition facts used to apply a Session-scoped refusal before delivery. */
  unreadBySession?: readonly (readonly [string, keyof NonNullable<UsageQuerySourceState['unreadSessions']>])[];
}>;

export type UsageHowYouWorkSourceSnapshot = Readonly<{
  query: UsageQuery;
  detail?: UsageHowYouWorkDetailInput;
  errorCode?: string;
  updateRequired?: OperationUpdateRequiredV1;
  sessionCoverage?: UsageSessionEvidenceCoverage;
  coachSessionCoverage?: UsageSessionEvidenceCoverage;
  asOfMs?: number;
  nightHours?: UsageWorkIntervalsInput['nightHours'];
}>;

export function resolveUsagePageAccountingReads(queries: readonly UsageQuery[], nowMs: number): Readonly<{ query: UsageQuery; period: ReturnType<typeof resolveUsageQueryPeriod> }>[] {
  const requests = new Map<string, Readonly<{ query: UsageQuery; period: ReturnType<typeof resolveUsageQueryPeriod> }>>();
  for (const candidate of queries) {
    const query = normalizeUsageQuery(candidate);
    if (!query.includeAccounting) continue;
    const period = resolveUsageQueryPeriod(query, nowMs);
    requests.set(getUsageQueryKey(query), { query, period });
    const comparison = resolveUsageComparisonQuery(query, period);
    if (comparison) requests.set(getUsageQueryKey(comparison), { query: comparison, period: comparison.period });
  }
  return [...requests.values()];
}

export function resolveUsagePageAccountingRequests(queries: readonly UsageQuery[], nowMs = Date.now()): UsageQuery[] {
  return resolveUsagePageAccountingReads(queries, nowMs).map(read => read.query);
}

/** Whether one source of a query slice is still being read; the slice is pending while any one is. */
export function isUsageQuerySourceOutstanding(query: UsageQuery, source: UsageQuerySourceState): boolean {
  return (source.status === 'pending' || source.status === 'not_loaded')
    && (source.source === 'work' ? query.includeWorkEvidence === true
      : source.source === 'how_you_work' ? query.includeSessionEvidence === true : true);
}

/** Translate an admitted Session or transcript observation into its Usage source state. */
export function projectUsageActivitySourceStatus(requested: boolean, settled: boolean, covered: boolean) {
  if (!requested) return 'not_loaded';
  if (!settled) return 'pending';
  return covered ? 'available' : 'partial';
}

export const USAGE_COACH_PREFERENCES_READ_SOURCE = 'how_you_work:coach';

function isUsageDetailPhase(source: UsageQuerySourceState): boolean {
  return source.source.startsWith('how_you_work:');
}

export function retainAccountingOnReadFailure(observed: UsageAccountingSourceSnapshot | undefined,
  value: UsageAnalyticsQueryResponse | undefined, asOfMs: number | undefined, readAtMs?: number): UsageAccountingSourceSnapshot | undefined {
  // Authority loss/cancellation never revives previously disclosed facts.
  if (!observed || observed.value !== undefined || value === undefined || observed.status !== 'error'
    || !canRetainUsageReadFailure(observed.errorCode)) return observed;
  return { ...observed, value, ...(asOfMs === undefined ? {} : { asOfMs }), ...(readAtMs === undefined ? {} : { readAtMs }) };
}

function projectUsageAccountingReadState(source: 'accounting' | 'comparison', snapshot: UsageAccountingSourceSnapshot | undefined,
  previous: UsageQuerySourceState | undefined): UsageQuerySourceState {
  const retained = snapshot?.value && (snapshot.status === 'pending' || snapshot.status === 'stale') ? previous : undefined;
  const asOfMs = snapshot?.asOfMs ?? retained?.asOfMs;
  const errorCode = snapshot?.errorCode ?? retained?.errorCode;
  const refusal = snapshot?.errorCode === undefined ? retained : snapshot;
  return { source, status: snapshot?.status ?? 'not_loaded',
    ...(asOfMs === undefined ? {} : { asOfMs }),
    ...(errorCode === undefined ? {} : { errorCode }),
    ...(refusal?.details === undefined ? {} : { details: refusal.details }),
    ...(refusal?.failureCause === undefined ? {} : { failureCause: refusal.failureCause }),
    ...(retained?.updateRequired === undefined ? {} : { updateRequired: retained.updateRequired }) };
}

/**
 * One deterministic page composition over already-authorized owner snapshots.
 * No accounting, vendor refresh, transport, cache or authority is invented here.
 */
export type UsageQuotaSourceSnapshot = Readonly<Omit<UsageQuerySourceState, 'source'> & {
  value?: readonly ConnectedServiceQuotaGetResultV1[];
  sharedQuota?: readonly UsageSharedQuota[];
  sources?: readonly UsageQuerySourceState[];
}>;

export type UsageSharedQuotaRead =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'available'; value: UsageSharedQuota }>
  | Readonly<{ kind: 'error'; errorCode: string }>;

export const USAGE_SHARED_QUOTA_READ_SOURCE = 'quota:shared';
export const USAGE_PERSONAL_QUOTA_REAUTH_ERROR_CODE = 'connected_account_needs_reauth';

/** Deduplicate the finite Home read without mixing the authority of distinct Session filters. */
export async function readUsageSharedQuotaByQuery(queries: readonly UsageQuery[],
  readSession: (sessionId: string) => Promise<UsageSharedQuotaRead>): Promise<ReadonlyMap<string, readonly UsageSharedQuotaRead[]>> {
  const reads = new Map<string, Promise<UsageSharedQuotaRead>>();
  const scoped = queries.filter(hasUsageSharedQuotaSessionScope);
  return new Map(await Promise.all(scoped.map(async query => {
    const sessions = typeof query.session === 'string' ? [query.session] : query.session;
    const rows = await Promise.all(sessions.map(sessionId => {
      let reading = reads.get(sessionId);
      if (!reading) {
        reading = readSession(sessionId);
        reads.set(sessionId, reading);
      }
      return reading;
    }));
    return [getUsageQueryKey(query), rows] as const;
  })));
}

/** Borrowed windows have no personal subscription, history or mutation target. */
export function mergeUsageSharedQuota(owned: UsageQuotaSourceSnapshot | undefined,
  reads: readonly UsageSharedQuotaRead[] | undefined): UsageQuotaSourceSnapshot | undefined {
  const shared = new Map<string, UsageSharedQuota>();
  let errorCode: string | undefined;
  for (const read of reads ?? []) {
    if (read.kind === 'available' && !shared.has(read.value.resourceId)) shared.set(read.value.resourceId, read.value);
    if (read.kind === 'error') errorCode ??= read.errorCode;
  }
  if (shared.size === 0 && !errorCode) return owned;
  const sources: UsageQuerySourceState[] = [...(owned?.sources ?? [])];
  if (owned?.status === 'error' && sources.length === 0) {
    const { value: _value, sharedQuota: _shared, sources: _sources, ...failure } = owned;
    sources.push({ source: 'quota:personal', ...failure });
  }
  sources.push({ source: USAGE_SHARED_QUOTA_READ_SOURCE,
    status: errorCode ? (shared.size > 0 ? 'partial' : 'error') : 'available', ...(errorCode ? { errorCode } : {}) });
  if (shared.size === 0 && !owned?.value?.length) return { status: 'error', errorCode, sources };
  const ownedComplete = !owned || owned.status === 'unsupported' || owned.status === 'available';
  return { status: ownedComplete && !errorCode ? 'available' : 'partial', sources,
    ...(owned?.value ? { value: owned.value } : {}), ...(owned?.asOfMs === undefined ? {} : { asOfMs: owned.asOfMs }),
    ...(shared.size > 0 ? { sharedQuota: [...shared.values()] } : {}),
  };
}

/** An unknown declaration can settle later. A conflict stays refused. */
function readUsagePlanCapability(capabilities: readonly string[] | null | undefined) {
    return capabilities === undefined ? 'unresolved' : capabilities?.includes('usage') ? 'confirmed' : 'ineligible';
}

/** Configured plan membership is independent of credential health and quota samples. */
export function countConfirmedUsagePlans(
    accounts: readonly AccountProfile['connectedAccountsV4'][number][],
    readCapabilities: (service: PluginContributionIdentityV1) => readonly string[] | null | undefined,
): number {
    const confirmed = new Set<string>();
    for (const { ref } of accounts) {
        if (readUsagePlanCapability(readCapabilities(ref.service)) === 'confirmed') {
            confirmed.add(createCanonicalJsonSigningInput(ref));
        }
    }
    return confirmed.size;
}

/** Distinguish an Account with no eligible sources from a completed empty quota read. */
export function projectUsageQuotaAccountSources<Account extends Readonly<{
    ref: Readonly<{ service: PluginContributionIdentityV1 }>;
    status: ConnectedServiceCredentialHealthStatusV1;
}>>(
    accounts: readonly Account[],
    // An unknown declaration (undefined) can be settled by Home. A conflict (null) stays refused.
    readCapabilities: (service: PluginContributionIdentityV1) => readonly string[] | null | undefined,
): Readonly<{ accounts: readonly Account[]; unavailable?: UsageQuotaSourceSnapshot }> {
    if (accounts.length === 0) {
        return { accounts: [], unavailable: { status: 'unsupported', errorCode: 'no_connected_accounts' } };
    }
    const capable = accounts.filter(({ ref: { service } }) => readUsagePlanCapability(readCapabilities(service)) !== 'ineligible');
    if (capable.length === 0) {
        return { accounts: [], unavailable: { status: 'unsupported', errorCode: 'no_quota_capable_accounts' } };
    }
    const eligible = capable.filter(({ status }) => !isConnectedServiceCredentialHealthStatusReconnectRequired(status));
    return eligible.length > 0 ? { accounts: eligible }
        : { accounts: [], unavailable: { status: 'error', errorCode: USAGE_PERSONAL_QUOTA_REAUTH_ERROR_CODE } };
}

export type UsageQuotaCoverageRead = Readonly<{
    value: ConnectedServiceQuotaGetResultV1 | null;
    state?: UsageQuerySourceState;
    pending?: boolean;
    unavailable?: boolean;
}>;

/** Project settled coverage from the admitted head and its history evidence. */
export function projectUsageQuotaSourceCoverage(source: string, value: ConnectedServiceQuotaGetResultV1 | null,
    nowMs: number, historyRequested: boolean): UsageQuerySourceState {
    const continuing = value?.history?.nextCursor != null;
    const partialHistory = value?.pageFacts?.historyStatus === 'partial';
    const current = value?.current ?? null;
    if (current && wasConnectedServiceQuotaObserved(current)) {
        const fresh = isConnectedServiceQuotaObservationFresh({
            observedAtMs: current.observedAtMs, nowMs, maxAgeMs: current.staleAfterMs,
        });
        // A finite continuation is an incomplete read. A settled day-summary
        // gap qualifies a fresh head and leaves an expired head stale.
        const status = continuing ? 'partial' : !fresh ? 'stale' : partialHistory ? 'partial' : 'available';
        return { source, status, asOfMs: current.fetchedAtMs };
    }
    // A completed head-only read can answer before the first provider observation.
    const completeEmptyRead = value !== null && !historyRequested && !continuing && !partialHistory
        && (current === null || current.state === 'not_loaded');
    return { source, status: completeEmptyRead ? 'available' : 'partial' };
}

/** Project the same aggregate from opened, progressing or retained qualified reads. */
export function projectUsageQuotaCoverage(reads: readonly UsageQuotaCoverageRead[],
    emptyStatus: UsageQuotaSourceSnapshot['status'], requestedHistoryPending = false): UsageQuotaSourceSnapshot {
    const value = reads.flatMap(read => read.value ? [read.value] : []);
    const sources = reads.flatMap(read => read.state ? [read.state] : []);
    const pending = reads.some(read => read.pending || read.state?.status === 'pending');
    const failure = sources.find(state => state.status !== 'unsupported' && state.errorCode);
    if (!value.length) {
        const unsupported = sources.length > 0 && sources.every(state => state.status === 'unsupported');
        const status = pending || requestedHistoryPending ? 'pending' : failure ? 'error' : unsupported ? 'unsupported' : emptyStatus;
        return { status, sources, ...(status === 'available' ? { value } : {}),
            ...(failure ? { errorCode: failure.errorCode } : {}) };
    }
    // Complete retained readings remain usable during replacement. A failed
    // reply cannot settle the batch while another requested history is held.
    const partial = pending || (requestedHistoryPending && failure !== undefined)
        || reads.some(({ state, value, unavailable }) => !value || unavailable
        || (state?.status !== 'available' && state?.status !== 'stale'));
    const clocks = value.flatMap(read => read.current && wasConnectedServiceQuotaObserved(read.current) ? [read.current.fetchedAtMs] : []);
    return { status: partial ? 'partial' : sources.some(state => state.status === 'stale') ? 'stale' : 'available',
        value, sources, ...(clocks.length ? { asOfMs: Math.min(...clocks) } : {}) };
}

/** A finished read of a period without any work: nothing was said in it, and that is known. */
const noWorkDetail: UsageHowYouWorkDetailInput = { status: 'available', acceptedInputs: [] };

export type UsagePageAggregationInput = Readonly<{
  queries: readonly UsageQuery[];
  normalizeAgentRoutingId?: NormalizeUsageAgentRoutingId;
  /** Opened Account preferences share one resolution path across UI, CLI and daemon callers. */
  accountSettings?: Readonly<Partial<Pick<AccountSettings,
    'usageNightHoursV1' | 'usageModelPriceOverridesV1' | 'usageCoachPreferencesV1'>>>;
  accounting?: readonly UsageAccountingSourceSnapshot[];
  work?: readonly UsageWorkSourceSnapshot[];
  howYouWork?: readonly UsageHowYouWorkSourceSnapshot[];
  /** Per-query progress for the staged private evidence read. */
  howYouWorkProgress?: ReadonlyMap<string, Readonly<{ pending: boolean; sources?: readonly UsageQuerySourceState[] }>>;
  /** Account preference is available independently of private Session detail; null explicitly clears it. */
  nightHours?: UsageWorkIntervalsInput['nightHours'] | null;
  nowMs?: number;
  quota?: UsageQuotaSourceSnapshot;
  /** Host-side finite reads keyed by their admitted query; never serialized. */
  quotaByQuery?: ReadonlyMap<string, UsageQuotaSourceSnapshot>;
  pools?: readonly UsagePoolSourceSnapshot[];
  sources?: readonly UsageQuerySourceState[];
  /** Already-opened machine labels authorized for this Account; absence withdraws retained labels. */
  sourceLocations?: readonly Readonly<{ machineId: string; displayLocation: string }>[];
  previous?: UsageQueryBatchResult;
  /** This finite read's last projection; reuses calculations without claiming a replacement read. */
  projectionPrevious?: UsageQueryBatchResult;
  pricingOverrides?: UsageModelPriceOverridesV1;
  coachPreferences?: UsageCoachPreferencesV1 | null;
}>;

/** A scoped read never borrows a sibling period's value or currentness. */
export function resolveUsageQuotaSourceSnapshot(input: Pick<UsagePageAggregationInput, 'quota' | 'quotaByQuery'>,
  query: UsageQuery): UsageQuotaSourceSnapshot | undefined {
  return input.quotaByQuery ? input.quotaByQuery.get(getUsageQueryKey(query)) : input.quota;
}

/** Shared B admission and source projection for accounting-backed and quota-only slices. */
export function projectUsageQuotaFields(query: UsageQuery, quota: UsagePageAggregationInput['quota'], observedPools: readonly UsageQueryPoolSnapshot[] | undefined,
  previousPools?: readonly UsageQueryPoolSnapshot[], nowMs?: number) {
  if (query.includeQuota === false) return { sources: [] as UsageQuerySourceState[] };
  const pools = observedPools?.map(pool => {
    const previous = previousPools?.find(candidate => sameStrictJsonValue(candidate.group, pool.group));
    if (!previous?.selection.value || !canRetainUsageReadFailure(pool.selection.errorCode)
      || (!['pending', 'not_loaded', 'error'].includes(pool.selection.status) && pool.selection.errorCode !== 'no_machine') || pool.selection.value
      || (pool.selection.machineId !== previous.selection.machineId && pool.selection.errorCode !== 'no_machine')
      || pool.activeAccountId !== previous.activeAccountId || !sameStrictJsonValue(pool.memberAccountIds, previous.memberAccountIds)) return pool;
    // A previous borrowed read cannot establish current Team quota disclosure.
    if ('borrowedQuota' in previous.selection.value) return pool;
    return { ...pool, selection: { ...pool.selection, machineId: previous.selection.machineId, value: previous.selection.value,
      status: 'stale' as const, ...(previous.selection.asOfMs === undefined ? {} : { asOfMs: previous.selection.asOfMs }) } };
  });
  const sources: UsageQuerySourceState[] = [
    { source: 'quota', status: quota?.status ?? 'not_loaded',
      ...(quota?.asOfMs === undefined ? {} : { asOfMs: quota.asOfMs }),
      ...(quota?.errorCode === undefined ? {} : { errorCode: quota.errorCode }) },
    ...(quota?.sources ?? []),
    ...(pools?.map(pool => ({ source: `selection:${pool.group.service.pluginId}/${pool.group.service.localId}:${pool.group.groupId}`,
      status: pool.selection.status, ...(pool.selection.asOfMs === undefined ? {} : { asOfMs: pool.selection.asOfMs }),
      ...(pool.selection.errorCode === undefined ? {} : { errorCode: pool.selection.errorCode }) })) ?? []),
  ];
  const admittedQuota = quota?.value && ['available', 'partial', 'stale'].includes(quota.status)
    ? nowMs === undefined ? [...quota.value] : projectUsageQuotaRefusals(pools, quota.value, nowMs) : undefined;
  const sharedQuota = hasUsageSharedQuotaSessionScope(query) && quota?.sharedQuota
    && ['available', 'partial', 'stale'].includes(quota.status) ? [...quota.sharedQuota] : undefined;
  const admittedPools = pools?.map(pool => ({ ...pool, selection: ['available', 'stale'].includes(pool.selection.status)
    ? pool.selection : { ...pool.selection, value: undefined } }));
  const pooledHeadline = projectUsagePoolHeadline(admittedPools, admittedQuota, sources, nowMs);
  return { sources,
    ...(admittedQuota ? { quota: admittedQuota } : {}),
    ...(sharedQuota ? { sharedQuota } : {}),
    ...(admittedPools ? { pools: admittedPools } : {}),
    ...(pooledHeadline ? { pooledHeadline } : {}),
  };
}

function retainPublicProfileDetail(previous: NonNullable<UsageQueryResultSlice['publicProfileEvidence']>): NonNullable<UsageQueryResultSlice['publicProfileEvidence']> {
  const { mergedPrs: _mergedPrs, mergedPrsInPeriod: _mergedPrsInPeriod, ...facts } = previous.facts;
  const { mergedPrs: _mergedPrCoverage, ...fieldCoverage } = previous.fieldCoverage;
  return {
    ...previous, facts, fieldCoverage,
    lenses: previous.lenses.map(lens => {
      const { mergedPrs: _mergedPrs, mergedPrsInPeriod: _mergedPrsInPeriod, ...facts } = lens.facts;
      return { ...lens, facts };
    }),
  };
}

/** Reallocate the same accounting facts after a sibling read withdraws Work admission. */
export function withdrawUsageQueryWork(slice: UsageQueryResultSlice, input: Readonly<{
  sessionIds: readonly string[];
  source?: UsageWorkSourceSnapshot;
}>, refused: ReadonlySet<string>): Readonly<{ slice: UsageQueryResultSlice; source?: UsageWorkSourceSnapshot }> {
  const unreadBySession = new Map(input.source?.unreadBySession);
  const withdrawn = input.sessionIds.filter(id => refused.has(id) && unreadBySession.get(id) !== 'not_entitled');
  if (!withdrawn.length) return { slice, source: input.source };
  for (const id of withdrawn) unreadBySession.set(id, 'not_entitled');
  const unreadSessions: NonNullable<UsageWorkSourceSnapshot['unreadSessions']> = {};
  for (const reason of unreadBySession.values()) unreadSessions[reason] = (unreadSessions[reason] ?? 0) + 1;

  const evidence = (input.source?.evidence ?? slice.work?.allocations.flatMap(row => row.evidence) ?? [])
    .filter(witness => unreadBySession.get(witness.sessionId) !== 'not_entitled');
  const branchEvidence = (input.source?.branchEvidence ?? slice.work?.branchAllocations.flatMap(row => row.evidence) ?? [])
    .filter(witness => unreadBySession.get(witness.sessionId) !== 'not_entitled');
  const pullRequestReadSessions = (input.source?.pullRequestReadSessions ?? [])
    .filter(id => unreadBySession.get(id) !== 'not_entitled');
  const checkoutFacts = (input.source?.checkoutFacts ?? readUsageWorkCheckoutFacts(slice))
    ?.filter(fact => unreadBySession.get(fact.sessionId) !== 'not_entitled');
  const sessionStarts = (input.source?.sessionStarts ?? (slice as ProjectedUsageSlice)[usagePageProjections]?.work.value.sessionStarts)
    ?.filter(fact => unreadBySession.get(fact.sessionId) !== 'not_entitled');
  const readable = evidence.length > 0 || branchEvidence.length > 0 || pullRequestReadSessions.length > 0
    || (checkoutFacts?.length ?? 0) > 0;
  const previous = slice.sources.find(source => source.source === 'work');
  const asOfMs = readable ? previous?.asOfMs : undefined;
  const status = readable ? 'partial' : 'error';
  const errorCode = 'work_evidence_failed';
  const clock = asOfMs === undefined ? {} : { asOfMs };
  const source: UsageWorkSourceSnapshot = { query: slice.requestedQuery, status, errorCode, ...clock,
    evidence, branchEvidence, pullRequestReadSessions, checkoutFacts, sessionStarts, unreadSessions, unreadBySession: [...unreadBySession] };

  const { work: priorWork, workSummary: _summary, mergedOutcomes: priorMerged, publicProfileEvidence,
    [usagePageProjections]: projections, ...other } = slice as ProjectedUsageSlice;
  const contributions = slice.accounting?.contributions;
  const work = priorWork && contributions && allocateUsageOutcomes({ contributions, evidence, branchEvidence });
  const mergedOutcomes = work && contributions && priorMerged && summarizeUsageMergedOutcomes({ work, contributions, period: priorMerged.period,
    timeZoneOffsetMinutes: priorMerged.timeZoneOffsetMinutes, pullRequestsRead: false });
  const workSummary = readable && work && contributions
    ? projectUsageWorkSummary(work.outcomes, false, { work, contributions }) : undefined;
  const pending = previous?.status === 'pending' && input.sessionIds.some(id => unreadBySession.get(id) !== 'not_entitled');
  const sources = slice.sources.map((current): UsageQuerySourceState => current.source === 'work' ? {
    source: 'work', status: pending ? 'pending' : status, errorCode, ...clock, unreadSessions,
  } : current);
  const replacement: ProjectedUsageSlice = { ...other, sources,
    pending: slice.pending && (sources.some(current => !isUsageDetailPhase(current)
      && isUsageQuerySourceOutstanding(slice.requestedQuery, current))
      || !!slice.comparison && isUsageQuerySourceOutstanding(slice.requestedQuery, slice.comparison.source)),
    ...(work === undefined ? {} : { work }), ...(workSummary === undefined ? {} : { workSummary }),
    ...(mergedOutcomes && mergedOutcomes.linkedMergedCount > 0 ? { mergedOutcomes } : {}),
    ...(publicProfileEvidence === undefined ? {} : { publicProfileEvidence: retainPublicProfileDetail(publicProfileEvidence) }),
  };
  if (projections) {
    // Keep accounting and detail projections while dropping the former Work inputs.
    replacement[usagePageProjections] = { ...projections,
      work: { inputs: {}, value: { work, summary: workSummary, profileLenses: [], checkoutFacts, sessionStarts } },
      sessionToMerge: { inputs: {}, value: work && sessionStarts?.length && priorMerged
        ? summarizeUsageSessionToMerge(work, sessionStarts, priorMerged.period) : undefined },
      mergedOutcomes: { inputs: {}, value: replacement.mergedOutcomes } };
  }
  return { source, slice: replacement };
}

/** Quota-only demand uses the same admitted B snapshots and result identity, without touching A or private evidence. */
export function resolveUsageQuotaPageAggregation(input: Pick<UsagePageAggregationInput, 'queries' | 'quota' | 'quotaByQuery' | 'pools' | 'sources' | 'previous' | 'nowMs'>): UsageQueryBatchResult {
  const poolsByQuery = new Map(input.pools?.map(snapshot => [getUsageQueryKey(snapshot.query), snapshot.value]));
  const queries = new Map(input.queries.map(candidate => {
    const query = normalizeUsageQuery(candidate);
    if (query.includeAccounting) throw new Error('Quota-only projection requires quota-only demand');
    return [getUsageQueryKey(query), query] as const;
  }));
  const results = [...queries].map(([key, query]): UsageQueryResultSlice => {
    const quota = resolveUsageQuotaSourceSnapshot(input, query);
    const { sources: quotaSources, ...quotaFields } = projectUsageQuotaFields(query, quota, poolsByQuery.get(key),
      input.previous?.results.find(slice => slice.key === key)?.pools, input.nowMs);
    const sources: UsageQuerySourceState[] = [
      { source: 'accounting', status: 'unsupported' },
      { source: 'work', status: 'not_loaded' },
      { source: 'how_you_work', status: 'not_loaded' },
      ...quotaSources,
      ...(!input.quotaByQuery && !quota?.sources ? input.sources ?? [] : [])
        .filter(source => query.includeQuota !== false && source.source.startsWith('quota:')),
    ];
    return { key, requestedQuery: query, shownQuery: query,
      ...quotaFields,
      sources, pending: sources.some(source => (source.source === 'quota' || source.source.startsWith('quota:') || source.source.startsWith('selection:'))
        && (source.status === 'pending' || source.status === 'not_loaded')) };
  });
  return retainUsageQueryResultReferences({ v: 1, results }, input.previous);
}

export function resolveUsagePageAggregation(input: UsagePageAggregationInput, fallbackCatalog: UsageModelPriceCatalog): UsageQueryBatchResult;
export function resolveUsagePageAggregation(input: UsagePageAggregationInput, fallbackCatalog: UsageModelPriceCatalog,
  hash: NativeSha256): UsageQueryBatchResult | Promise<UsageQueryBatchResult>;
export function resolveUsagePageAggregation(input: UsagePageAggregationInput, fallbackCatalog: UsageModelPriceCatalog,
  hash: NativeSha256 | undefined): UsageQueryBatchResult | Promise<UsageQueryBatchResult>;
export function resolveUsagePageAggregation(input: UsagePageAggregationInput, fallbackCatalog: UsageModelPriceCatalog,
  hash?: NativeSha256): UsageQueryBatchResult | Promise<UsageQueryBatchResult> {
  const pricingOverrides = input.pricingOverrides ?? input.accountSettings?.usageModelPriceOverridesV1;
  const coachPreferences = input.coachPreferences === undefined
    ? input.accountSettings?.usageCoachPreferencesV1 : input.coachPreferences;
  const configuredNightHours = input.nightHours === undefined
    ? input.accountSettings?.usageNightHoursV1 : input.nightHours;
  const queries = new Map<string, UsageQuery>();
  for (const candidate of input.queries) {
    const query = normalizeUsageQuery(candidate);
    const key = getUsageQueryKey(query);
    if (!queries.has(key)) queries.set(key, query);
  }
  const accounting = new Map<string, UsageAccountingSourceSnapshot>(input.accounting?.map(snapshot => [getUsageQueryKey(snapshot.query), {
    ...snapshot,
    asOfMs: snapshot.asOfMs ?? (snapshot.value ? resolveUsageAccountingAsOfMs(snapshot.value) : undefined),
  }]));
  const pricingReuseFor = createUsagePricingReuseResolver();
  const sourceLocations = new Map(input.sourceLocations?.map(location => [location.machineId, location.displayLocation]));
  const projectSourceLocations = (value: UsageAnalyticsQueryResponse) => {
    const coverage = value.coverage;
    if (!coverage) return value;
    const known = accountingSourceLocationProjections.get(value);
    if (known && sameStrictJsonValue(known.locations, input.sourceLocations)) return known.value;
    const sources = coverage.sources.map(candidate => {
      // Facts were admitted by the A boundary. Only the authorized client label
      // can expire here; removing it does not require parsing those facts again.
      const current = candidate as typeof candidate & { displayLocation?: string };
      const displayLocation = candidate.machineId ? sourceLocations.get(candidate.machineId) : undefined;
      if (current.displayLocation === displayLocation && (displayLocation !== undefined || !('displayLocation' in current))) return candidate;
      const { displayLocation: _previous, ...source } = current;
      return { ...source, ...(displayLocation === undefined ? {} : { displayLocation }) };
    });
    const projected = sources.every((source, index) => source === coverage.sources[index]) ? value
      : { ...value, coverage: { ...coverage, sources } };
    accountingSourceLocationProjections.set(value, { locations: input.sourceLocations, value: projected });
    return projected;
  };
  const projectPrices = (snapshot: UsageAccountingSourceSnapshot | undefined) => {
    if (!snapshot) return snapshot;
    const projected = projectUsageAccountingSnapshotPrices(snapshot, pricingOverrides, fallbackCatalog, accounting.values(), undefined,
      () => snapshot.value ? pricingReuseFor(snapshot.value, pricingOverrides, snapshot.query.costBasis) : undefined);
    const key = getUsageQueryKey(projected.query);
    if (accounting.get(key)?.value === projected.value) accounting.set(key, projected);
    return projected.priceProjection ? { ...projected, value: projected.priceProjection.value } : projected;
  };
  const work = new Map(input.work?.map(snapshot => [getUsageQueryKey(snapshot.query), snapshot]));
  const howYouWork = new Map(input.howYouWork?.map(snapshot => [getUsageQueryKey(snapshot.query), snapshot]));
  const poolsByQuery = new Map(input.pools?.map(snapshot => [getUsageQueryKey(snapshot.query), snapshot.value]));
  const previous = new Map(input.previous?.results.map(slice => [slice.key, slice]));
  const projectionPrevious = new Map((input.projectionPrevious ?? input.previous)?.results.map(slice => [slice.key, slice]));
  const results = [...queries].map(([key, query]) => {
    if (!query.includeAccounting) return resolveUsageQuotaPageAggregation({ ...input, queries: [query] }).results[0]!;
    const observed = accounting.get(key);
    const prior = previous.get(key);
    const admitted = (projectionPrevious.get(key) as ProjectedUsageSlice | undefined)?.[usagePageProjections];
    const pools = poolsByQuery.get(key);
    const quota = resolveUsageQuotaSourceSnapshot(input, query);
    const { sources: quotaSources, ...quotaFields } = projectUsageQuotaFields(query, quota, pools, prior?.pools, input.nowMs);
    const sourceStates = (input.sources ?? []).filter(source => !source.source.startsWith('quota:')
      || query.includeQuota !== false && !input.quotaByQuery && !quota?.sources);
    const priorAccountingSource = prior?.accounting ? prior.sources.find(source => source.source === 'accounting') : undefined;
    const retainedAccounting = retainAccountingOnReadFailure(observed, prior?.accounting,
      priorAccountingSource?.asOfMs, prior && readUsageAccountingReadAtMs(prior));
    const snapshot = projectPrices(retainedAccounting);
    const readPeriod = observed?.period ?? (input.nowMs !== undefined ? resolveUsageQueryPeriod(query, input.nowMs)
      : 'relative' in query.period ? snapshot?.value?.coverage?.range ?? query.period : query.period);
    // A failed refresh retains the prior accounting window as well as its
    // values; it cannot compare those values against a later requested range.
    const period = 'relative' in query.period ? readBoundedAccountingPeriod(snapshot?.value) ?? readPeriod : readPeriod;
    const workSnapshot = work.get(key);
    const detailSnapshot = howYouWork.get(key);
    const detailProgress = input.howYouWorkProgress?.get(key);
    const initialDetailSource = sourceStates.find(source => source.source === 'how_you_work');
    const detailAuthorized = canRetainUsageReadFailure(detailSnapshot?.errorCode);
    const readDetail = detailAuthorized ? detailSnapshot?.detail : undefined;
    const priorDetail = admitted?.howYouWork.inputs.detail as UsageHowYouWorkDetailInput | undefined;
    // Reconcile the complete admitted detail, including its wrapper. Source
    // phases rebuild equal arrays; retaining only facts still re-runs every
    // downstream detail reducer for those unchanged publications.
    const observedDetail = readDetail && priorDetail ? retainUsageMembers(readDetail, priorDetail) : readDetail;
    const pendingDetail = !detailSnapshot && (detailProgress?.pending ?? initialDetailSource?.status === 'pending');
    // A failed replacement has no new admission. A supplied detail (including
    // an unknown/refused result) supersedes old facts even if another read failed.
    const failedDetail = detailSnapshot?.errorCode !== undefined && !detailSnapshot.detail && detailAuthorized;
    // Public detail cannot retain turns that the current accounting population
    // no longer admits. Ordinary personal-history refresh keeps its existing behavior.
    const canRetainDetail = query.population !== 'public_eligible_personal' && query.execution === undefined
      || snapshot?.value?.contributions !== undefined && snapshot.value.contributions === prior?.accounting?.contributions
      || hasSameUsageQueryWorkEvidenceMembership({
      query, normalizeAgentRoutingId: input.normalizeAgentRoutingId,
      contributions: snapshot?.value?.contributions, previousContributions: prior?.accounting?.contributions,
      sessionMembership: readUsageAccountingSessionMembership(snapshot?.value),
      previousSessionMembership: readUsageAccountingSessionMembership(prior?.accounting),
    });
    const retainedDetail = canRetainDetail && (pendingDetail || failedDetail) ? prior : undefined;
    const retainedNightHours = retainedDetail?.howYouWork?.nightShift;
    const priorWorkSource = prior?.sources.find(source => source.source === 'work');
    // Missing evidence on an ordinary failed read is not a replacement. An
    // explicit empty admission/quarantine still withdraws the old witnesses.
    const failedWork = workSnapshot?.status === 'error' && workSnapshot.evidence === undefined
      && workSnapshot.branchEvidence === undefined && canRetainUsageReadFailure(workSnapshot.errorCode)
      && (prior?.workSummary !== undefined || prior?.mergedOutcomes !== undefined
        || prior?.publicProfileEvidence?.facts.mergedPrs !== undefined
        || prior?.work !== undefined && (priorWorkSource?.status === 'available'
          || priorWorkSource?.status === 'partial' || priorWorkSource?.status === 'stale'));
    const pendingWork = workSnapshot?.status === 'pending';
    const pendingWorkRetention = pendingWork ? workSnapshot.retainWorkSessionIds : undefined;
    const progressingWork = pendingWorkRetention !== undefined;
    const retainWork = pendingWork || failedWork;
    // Only a readable answer can lend its date to a replacement. Pending and
    // stale dates already came from a readable answer through this projection.
    const priorWorkReadable = retainWork && (priorWorkSource?.status === 'available'
      || priorWorkSource?.status === 'pending' || priorWorkSource?.status === 'stale'
      || priorWorkSource?.status === 'partial' && (prior?.workSummary?.pullRequestsRead === true
        || (prior?.work?.outcomes.length ?? 0) > 0 || (prior?.work?.branches.length ?? 0) > 0
        || prior?.work?.allocations.some(row => row.evidence.length > 0)
        || prior?.work?.branchAllocations.some(row => row.evidence.length > 0)));
    const workAsOfMs = retainWork ? (priorWorkReadable ? priorWorkSource?.asOfMs : undefined) : workSnapshot?.asOfMs;
    // The pending snapshot can lend the old links and date, never its old unread counts.
    const unreadWorkSessions = workSnapshot?.unreadSessions;
    // Accounting admits the Work turns. With no turns to read, an equal
    // unknown answer stays admitted until accounting supplies new membership.
    const awaitingWorkMembership = pendingWork && priorWorkSource?.status === 'unknown'
      && priorWorkSource.errorCode === undefined && priorWorkSource.unreadSessions === undefined
      && snapshot?.value !== undefined && !readUsageWorkSessionTurns(snapshot.value)?.length;
    // A pending reread carries readable witnesses and their date, while its
    // status describes the replacement. An identical settled failure can reuse its state.
    const workSource: UsageQuerySourceState = awaitingWorkMembership || priorWorkSource !== undefined && isUsageWorkReadFailureCode(priorWorkSource.errorCode)
      && failedWork && priorWorkSource.status === 'stale'
      && workSnapshot.errorCode === priorWorkSource.errorCode
      && workSnapshot.updateRequired === priorWorkSource.updateRequired
      && sameStrictJsonValue(unreadWorkSessions ?? null, priorWorkSource.unreadSessions ?? null) ? priorWorkSource
      : { source: 'work', status: failedWork ? 'stale' : workSnapshot?.status ?? 'not_loaded',
        ...(workAsOfMs === undefined ? {} : { asOfMs: workAsOfMs }),
        ...(workSnapshot?.errorCode === undefined ? {} : { errorCode: workSnapshot.errorCode }),
        ...(unreadWorkSessions === undefined ? {} : { unreadSessions: unreadWorkSessions }),
        ...(workSnapshot?.updateRequired === undefined ? {} : { updateRequired: workSnapshot.updateRequired }) };
    // Retained evidence remains attached to this exact query while its owner
    // rereads it. Allocation always recomputes over the current contributions;
    // a terminal refusal below removes that previously admitted evidence.
    const retainedWork = retainWork ? prior?.work : undefined;
    const currentWork = workSnapshot?.status === 'available' || workSnapshot?.status === 'partial';
    const readableWork = currentWork || progressingWork || workSnapshot?.status === 'stale';
    // An open query is projected only up to a witnessed source as-of. It is not
    // relabelled as a different bounded query or filled forward to this clock.
    const startMs = period.startMs ?? 0;
    const endMs = period.endMs ?? detailSnapshot?.asOfMs;
    const previousCalendar = admitted?.calendar;
    // The calendar reduction witnesses the exact accounting object. Retaining
    // an equal reduction across a new admission detaches it from that witness.
    const calendar = projectAdmittedUsageInputs(previousCalendar?.inputs.accounting === snapshot?.value ? previousCalendar : undefined, {
      accounting: snapshot?.value, startMs, endMs, authorized: canRetainUsageReadFailure(snapshot?.errorCode),
    }, () => snapshot && endMs !== undefined && endMs >= startMs
      ? projectUsageAccountingSnapshotCalendar(snapshot, accounting.values(), { startMs, endMs }).agentCalendarAccounting : undefined);
    const currentSnapshot = accounting.get(key);
    if (calendar.value && currentSnapshot && currentSnapshot.value === observed?.value) accounting.set(key,
      { ...currentSnapshot, agentCalendarAccounting: calendar.value });
    const nightHours = configuredNightHours === undefined ? detailSnapshot?.nightHours ?? (retainedNightHours
      ? { startHour: retainedNightHours.startHour, endHour: retainedNightHours.endHour } : undefined) : configuredNightHours ?? undefined;
    const retainedHowYouWork = retainedDetail?.howYouWork;
    const detailNowMs = input.nowMs ?? detailSnapshot?.asOfMs;
    const sessionCoverage = detailAuthorized ? detailSnapshot?.sessionCoverage : undefined;
    const hadNoWork = observedDetail?.status === 'unknown' && !detailSnapshot?.errorCode && sessionCoverage?.selected === 0
      && snapshot?.value?.totals.eventCount === 0 && usageQueryNeedsSessionCandidates(query);
    const howYouWorkDetail = hadNoWork ? noWorkDetail : observedDetail;
    const calendarStartMs = endMs === undefined ? undefined
      : resolveUsageQueryPeriod(query, endMs).startMs === undefined ? undefined : startMs;
    const priorDetailPeriod = admitted?.howYouWork.period;
    const detailPeriod = endMs === undefined || endMs < startMs ? undefined
      : priorDetailPeriod?.startMs === startMs && priorDetailPeriod.endMs === endMs ? priorDetailPeriod : { startMs, endMs };
    const projectedDetailFacts = projectAdmittedUsageInputs(admitted?.howYouWork, {
      accounting: snapshot?.value, detail: howYouWorkDetail, calendar: calendar.value, startMs, endMs, calendarStartMs,
      selectedSessions: sessionCoverage?.selected, admittedSessions: sessionCoverage?.admitted, unreadSessions: sessionCoverage?.notRead,
      // The resolver uses this clock only to select today's calendar day.
      todayStartMs: detailNowMs === undefined ? undefined
        : resolveUsageBucketBounds('day', detailNowMs, query.timeZoneOffsetMinutes).bucketStartMs,
      nightStartHour: nightHours?.startHour, nightEndHour: nightHours?.endHour,
      retaining: retainedHowYouWork !== undefined,
      retained: retainedHowYouWork === admitted?.howYouWork.value && admitted?.howYouWork.inputs.retaining
        ? admitted.howYouWork.inputs.retained : retainedHowYouWork,
    }, () => !detailPeriod ? undefined : retainUsageHowYouWorkReferences(resolveUsageHowYouWork({
      period: detailPeriod, timeZoneOffsetMinutes: query.timeZoneOffsetMinutes,
      accounting: snapshot?.value, detail: howYouWorkDetail,
      accountingCalendar: calendar.value,
      calendarPeriod: { startMs: calendarStartMs, endMs: detailPeriod.endMs },
      includeSteering: query.includeTranscriptEvidence,
      includeAgentCalendar: hasUsageAccountingCalendarDemand(query),
      costMode: query.costBasis,
      sessionCoverage,
      retained: retainedHowYouWork,
      nowMs: detailNowMs, nightHours,
    }), admitted?.howYouWork.value));
    const detailFacts: UsagePageProjections['howYouWork'] = projectedDetailFacts === admitted?.howYouWork
      ? projectedDetailFacts : { ...projectedDetailFacts, period: detailPeriod };
    const detailProjection = detailFacts.value;
    const admittedDetail = observedDetail?.status === 'unknown' ? undefined : observedDetail;
    const coachEvidence = admittedDetail?.coach;
    const coachAsOfMs = (admittedDetail ? detailSnapshot?.asOfMs : undefined) ?? snapshot?.asOfMs ?? retainedDetail?.coach?.asOfMs ?? null;
    const coachEndMs = endMs ?? coachAsOfMs;
    const coachCurrentness = coachAsOfMs === null ? 'unknown' : detailSnapshot?.errorCode || snapshot?.status === 'error' || snapshot?.status === 'stale' ? 'stale'
      : snapshot?.status === 'available' || admittedDetail ? 'current' : 'unknown';
    // Keep the last projection's object while the plan reading says the same, so it re-evaluates nothing.
    // A rolling period always reaches now; a chosen range that is over has no reset ahead of it.
    const readAllowance = query.includeSessionEvidence && query.includeCoach !== false
      && ('relative' in query.period || (coachAsOfMs !== null && coachEndMs !== null && coachAsOfMs <= coachEndMs))
      ? projectUsageCoachUnusedAllowance(quotaFields.quota, coachAsOfMs, startMs) : undefined;
    const admittedAllowance = admitted?.coach.inputs.unusedAllowance as typeof readAllowance;
    const unusedAllowance = readAllowance && admittedAllowance && sameStrictJsonValue(readAllowance, admittedAllowance)
      ? admittedAllowance : readAllowance;
    const priorCoachInputs = (prior as ProjectedUsageSlice | undefined)?.[usagePageProjections]?.coach.inputs;
    // Compact delivery retains accounting totals, but lacks the requests needed
    // to re-evaluate Coach. Keep the witnessed evaluation if private admission
    // is unchanged. Newly read or withdrawn private evidence still takes effect.
    const retainedCoachAccounting = retainedAccounting?.status === 'error' && retainedAccounting.value !== undefined
      && retainedAccounting.value === prior?.accounting && retainedAccounting.value.contributions === undefined
      && canRetainUsageReadFailure(retainedAccounting.errorCode) && canRetainDetail && admittedDetail
      && priorCoachInputs?.hasDetail === true
      && priorCoachInputs.selectedSessions === detailSnapshot?.coachSessionCoverage?.selected
      && priorCoachInputs.admittedSessions === detailSnapshot?.coachSessionCoverage?.admitted
      && priorCoachInputs.unreadSessions === detailSnapshot?.coachSessionCoverage?.notRead
      && sameStrictJsonValue(priorCoachInputs.permissions ?? null, admittedDetail.permissions ?? null)
      && sameStrictJsonValue(priorCoachInputs.evidence ?? null, coachEvidence ?? null) ? prior?.coach : undefined;
    // Source-only initial progress has no observed Coach evidence to retain.
    const priorCoach = retainedDetail?.coach ?? retainedCoachAccounting;
    const retainedCoach = coachPreferences === null || priorCoach?.asOfMs === null ? undefined : priorCoach;
    const coachSessionCoverage = (detailAuthorized ? detailSnapshot?.coachSessionCoverage : undefined) ?? retainedCoach?.sessionCoverage;
    const coachFacts = projectAdmittedUsageInputs<UsagePageProjections['coach']['value']>(admitted?.coach, {
      accounting: snapshot?.value, evidence: coachEvidence, hasDetail: admittedDetail !== undefined,
      permissions: admittedDetail?.permissions, startMs, endMs: coachEndMs, asOfMs: coachAsOfMs,
      currentness: coachCurrentness, pricingOverrides, preferences: coachPreferences, unusedAllowance,
      selectedSessions: coachSessionCoverage?.selected, admittedSessions: coachSessionCoverage?.admitted,
      unreadSessions: coachSessionCoverage?.notRead, retaining: retainedCoach !== undefined,
      retained: retainedCoach === admitted?.coach.value && admitted?.coach.inputs.retaining
        ? admitted.coach.inputs.retained : retainedCoach,
    }, () => {
      if (!query.includeSessionEvidence || query.includeCoach === false) return undefined;
      const hasPeriod = coachEndMs !== null && coachEndMs !== undefined && coachEndMs >= startMs;
      // Previously disabled checks can expose newly requested evidence even
      // during retention. Evaluate only when that output can actually survive.
      const reenabled = (evaluation: NonNullable<typeof retainedCoach>['evaluations'][number]) => evaluation.status === 'disabled'
        && projectRetainedCoachConfiguration(coachPreferences, evaluation)?.status === 'insufficient_evidence'
        && (evaluation.detectorId !== 'model_misfit' || coachPreferences?.modelSuggestion !== 'complete_only');
      const coach = !hasPeriod || retainedCoach && !retainedCoach.evaluations.some(reenabled) ? undefined : evaluateUsageCoach({
        ...coachEvidence,
        ...(admittedDetail ? { detail: { ...coachEvidence?.detail,
          coverage: coachEvidence?.detail?.coverage ?? 'partial',
          ...(admittedDetail.permissions === undefined ? {} : { permissions: admittedDetail.permissions }),
        } } : {}),
        queryKey: key, period: { startMs, endMs: coachEndMs }, asOfMs: coachAsOfMs,
        currentness: coachCurrentness,
        accounting: snapshot?.value,
        pricingOverrides,
        preferences: coachPreferences,
        unusedAllowance,
        previousEvaluation: admitted?.coach.value,
      }, fallbackCatalog, snapshot?.priceProjection?.input
        ? pricingReuseFor(snapshot.priceProjection.input, pricingOverrides, query.costBasis) : undefined, hash);
      const retain = (coach: typeof retainedCoach) => {
        const retainedEvaluations = retainedCoach?.evaluations.map(evaluation => {
          // Retention must not revive evidence that the current evaluator's configuration refuses.
          const configured = hasPeriod ? projectRetainedCoachConfiguration(coachPreferences, evaluation) : undefined;
          if (configured) return evaluation.status === 'disabled' && reenabled(evaluation)
            ? coach?.evaluations.find(row => row.detectorId === evaluation.detectorId) ?? configured : configured;
          if (evaluation.status === 'disabled' || evaluation.detectorId === 'model_misfit'
            && coachPreferences?.modelSuggestion === 'complete_only') return evaluation;
          return evaluation.status === 'finding'
            ? { ...evaluation, finding: { ...evaluation.finding, currentness: 'stale' as const, remedy: null, action: null } } : evaluation;
        });
        const coachProjection = retainedCoach && retainedEvaluations ? { ...retainedCoach, currentness: 'stale' as const,
          evaluations: retainedEvaluations, findings: retainedEvaluations.flatMap(evaluation => evaluation.status === 'finding' ? [evaluation.finding] : []) } : coach;
        const digestSuggestion = coachProjection && createUsageCoachDigestSuggestion(query, coachProjection.period);
        return coachProjection && { ...coachProjection,
          ...(coachSessionCoverage === undefined ? {} : { sessionCoverage: coachSessionCoverage }),
          ...(digestSuggestion === undefined ? {} : { digestSuggestion }),
        };
      };
      return coach instanceof Promise ? coach.then(retain) : retain(coach);
    });
    // The accounting-only envelope is not a private observation. Copy this
    // metadata only when the retained private detail was actually projected.
    const retainedPrivateDetail = detailProjection && detailProjection.detailStatus !== 'unknown' ? retainedDetail : undefined;
    const priorDetailSource = retainedPrivateDetail?.sources.find(source => source.source === 'how_you_work');
    const detailSourceStatus: UsageQuerySourceState['status'] = detailProgress?.pending ? 'pending'
      : !detailSnapshot?.errorCode ? detailProjection?.detailStatus ?? 'unknown'
        : detailAuthorized && (retainedDetail?.howYouWork || retainedDetail?.publicProfileEvidence || observedDetail && observedDetail.status !== 'unknown') ? 'stale' : 'error';
    const detailAsOfMs = detailSnapshot?.asOfMs ?? priorDetailSource?.asOfMs;
    const detailErrorCode = detailSnapshot?.errorCode ?? priorDetailSource?.errorCode;
    const detailUpdateRequired = detailSnapshot?.updateRequired ?? priorDetailSource?.updateRequired;
    const detailSource: UsageQuerySourceState | undefined = !query.includeSessionEvidence ? { source: 'how_you_work', status: 'not_loaded' }
      : detailSnapshot || detailProgress ? {
        source: 'how_you_work', status: detailSourceStatus,
        ...(detailErrorCode === undefined ? {} : { errorCode: detailErrorCode }),
        ...(detailUpdateRequired === undefined ? {} : { updateRequired: detailUpdateRequired }),
        ...(detailAsOfMs === undefined ? {} : { asOfMs: detailAsOfMs }),
      } : initialDetailSource && { ...priorDetailSource, ...initialDetailSource };
    const currentDetailPhases = query.includeSessionEvidence
      ? detailProgress?.sources ?? sourceStates.filter(isUsageDetailPhase) : [];
    // Retained Activity carries its own phases. Coach preferences report the
    // current acquisition, independently of whether Activity could be read.
    const detailPhases = !query.includeSessionEvidence ? [] : retainedPrivateDetail
      ? [
        ...retainedPrivateDetail.sources.filter(source => isUsageDetailPhase(source) && source.source !== USAGE_COACH_PREFERENCES_READ_SOURCE),
        ...currentDetailPhases.filter(source => source.source === USAGE_COACH_PREFERENCES_READ_SOURCE),
      ]
      : currentDetailPhases;
    const sources: UsageQuerySourceState[] = [
      projectUsageAccountingReadState('accounting', snapshot, priorAccountingSource),
      ...projectUsageAccountingSourceStates(snapshot?.value),
      ...quotaSources,
      workSource,
      ...sourceStates.filter(source => source.source !== 'how_you_work' && !isUsageDetailPhase(source)),
      ...(detailSource ? [detailSource] : []),
      ...detailPhases,
    ];
    // Inputs are admitted owner snapshots; this projection is not a wire boundary.
    // Parsing here clones the same full history for every widget on every source
    // revision. Keep its identity and validate the batch at the Action/Resource boundary.
    const accountingValue = snapshot?.value;
    const workEvidence = readableWork ? workSnapshot?.evidence : undefined;
    const branchEvidence = readableWork ? workSnapshot?.branchEvidence : undefined;
    // Retained links are witnesses, but only this read establishes PR coverage.
    const readSessions = currentWork ? workSnapshot.pullRequestReadSessions : undefined;
    const checkoutFacts = readableWork ? workSnapshot?.checkoutFacts : undefined;
    const sessionStarts = readableWork ? workSnapshot?.sessionStarts : undefined;
    const countMergeDates = query.workProjection === 'summary' || query.population === 'public_eligible_personal';
    const workPeriod = countMergeDates && endMs !== undefined && endMs >= startMs ? { startMs, endMs } : undefined;
    const workFacts = projectAdmittedUsageInputs(admitted?.work, {
      accounting: accountingValue, evidence: workEvidence, branchEvidence, readSessions, checkoutFacts, sessionStarts,
      readable: readableWork, retaining: retainWork, pendingRetention: pendingWorkRetention,
      workPeriodStartMs: workPeriod?.startMs, workPeriodEndMs: workPeriod?.endMs,
      retained: retainedWork === admitted?.work.value.work && admitted?.work.inputs.retaining ? admitted.work.inputs.retained : retainedWork,
    }, (): UsageWorkReadProjection => {
      const retainSessions = pendingWorkRetention && new Set(pendingWorkRetention);
      const retainedEvidence = retainedWork?.allocations.flatMap(row => row.evidence) ?? [];
      const retainedBranches = retainedWork?.branchAllocations.flatMap(row => row.evidence) ?? [];
      const work = !query.includeWorkEvidence || accountingValue?.contributions === undefined ? undefined : allocateUsageOutcomes({
        contributions: accountingValue.contributions,
        evidence: retainSessions ? [...retainedEvidence.filter(row => retainSessions.has(row.sessionId)), ...(workEvidence ?? [])]
          : retainWork ? retainedEvidence : workEvidence ?? [],
        branchEvidence: retainSessions ? [...retainedBranches.filter(row => retainSessions.has(row.sessionId)), ...(branchEvidence ?? [])]
          : retainWork ? retainedBranches : branchEvidence ?? [],
      });
      const admittedTurns = readableWork && query.includeWorkEvidence ? readUsageWorkSessionTurns(accountingValue) : undefined;
      const pullRequestsRead = hasUsagePullRequestRead(admittedTurns, readSessions);
      const summary = work && accountingValue?.contributions && (readableWork || retainWork)
        ? projectUsageWorkSummary(work.outcomes, pullRequestsRead, { work, contributions: accountingValue.contributions }, workPeriod)
        : admittedTurns ? projectUsageWorkSummary(resolveUsageWorkOutcomeAdmissions({ turns: admittedTurns, evidence: workEvidence ?? [] }).outcomes,
          pullRequestsRead, undefined, workPeriod) : undefined;
      const profileLenses = query.population === 'public_eligible_personal' && query.includeWorkEvidence && accountingValue
        && (workEvidence !== undefined || readSessions !== undefined)
        ? projectUsagePublicWorkLenses(accountingValue, workEvidence ?? [], readSessions, workPeriod) : [];
      return { work, summary, profileLenses, checkoutFacts, sessionStarts };
    });
    const { work: workProjection, summary: workSummary, profileLenses } = workFacts.value;
    const pullRequestsRead = workSummary?.pullRequestsRead === true;
    const workContributions = workProjection ? accountingValue?.contributions : undefined;
    const mergedPeriod = workContributions ? resolveUsageMergedOutcomePeriod(period, workAsOfMs) : undefined;
    const mergedFacts = projectAdmittedUsageInputs(admitted?.mergedOutcomes, {
      work: workProjection, contributions: workContributions,
      startMs: mergedPeriod?.startMs, endMs: mergedPeriod?.endMs, pullRequestsRead,
    }, () => {
      if (!workProjection || !workContributions || !mergedPeriod) return undefined;
      const evidence = summarizeUsageMergedOutcomes({ work: workProjection, contributions: workContributions, period: mergedPeriod,
        timeZoneOffsetMinutes: query.timeZoneOffsetMinutes, pullRequestsRead });
      return pullRequestsRead || evidence.linkedMergedCount > 0 ? evidence : undefined;
    });
    const mergeSessionStarts = workFacts.value.sessionStarts;
    const sessionToMerge = projectAdmittedUsageInputs(admitted?.sessionToMerge, {
      work: workProjection, sessionStarts: mergeSessionStarts, startMs: mergedPeriod?.startMs, endMs: mergedPeriod?.endMs,
    }, () => workProjection && mergeSessionStarts?.length && mergedPeriod
      ? summarizeUsageSessionToMerge(workProjection, mergeSessionStarts, mergedPeriod) : undefined);
    const retainedProfile = retainedDetail?.publicProfileEvidence
      ? retainPublicProfileDetail(retainedDetail.publicProfileEvidence) : undefined;
    const publicProfileEvidence = profileLenses.length ? {
      ...retainedProfile, facts: { ...retainedProfile?.facts, ...(workSummary?.mergedPrCount === undefined ? {} : { mergedPrs: workSummary.mergedPrCount }) },
      fieldCoverage: retainedProfile?.fieldCoverage ?? {},
      lenses: profileLenses.map(lens => {
        const previous = retainedProfile?.lenses.find(row => row.execution === lens.execution);
        return { ...previous, ...lens, facts: { ...previous?.facts, ...lens.facts } };
      }),
    } : retainedProfile;
    const planInsights = projectAdmittedUsageInputs(admitted?.planInsights, {
      accounting: snapshot?.value, asOfMs: snapshot?.asOfMs, startMs: period.startMs, endMs: period.endMs,
      howYouWork: detailProjection, nowMs: input.nowMs,
      quota: query.includeQuota !== false && quota?.value && ['available', 'partial', 'stale'].includes(quota.status) ? quota.value : undefined, pools,
    }, () => projectUsagePlanInsights({ query: { ...query, period }, nowMs: input.nowMs, accounting: snapshot?.value, accountingAsOfMs: snapshot?.asOfMs,
      howYouWork: detailProjection,
      quota: query.includeQuota !== false ? quotaFields.quota : undefined }));
    const costFactTotals = projectAdmittedUsageInputs(admitted?.costFactTotals, { facts: snapshot?.value?.costFacts, available: snapshot?.value !== undefined },
      () => snapshot?.value === undefined ? undefined : projectUsageCostFactTotals(snapshot.value.costFacts ?? []));
    const projectSlice = (coachFacts: UsagePageProjections['coach']): ProjectedUsageSlice => {
      // For rolling queries, only published coverage or Coach evidence identifies
      // the current window, including while prior accounting is retained.
      const comparisonPeriod = 'relative' in query.period
        ? readWitnessedUsageComparisonPeriod(snapshot?.value, coachFacts.value?.period)
        : period;
      const comparisonQuery = resolveUsageComparisonQuery(query, comparisonPeriod);
      const previousComparison = comparisonQuery && prior?.comparison
        && getUsageQueryKey(prior.comparison.query) === getUsageQueryKey(comparisonQuery) ? prior.comparison : undefined;
      const comparisonSnapshot = comparisonQuery ? projectPrices(retainAccountingOnReadFailure(accounting.get(getUsageQueryKey(comparisonQuery)),
        previousComparison?.accounting, previousComparison?.source.asOfMs)) : undefined;
      const comparisonSource = projectUsageAccountingReadState('comparison', comparisonSnapshot,
        previousComparison?.accounting ? previousComparison.source : undefined);
      const comparisonCostFactTotals = projectAdmittedUsageInputs(admitted?.comparisonCostFactTotals, { facts: comparisonSnapshot?.value?.costFacts,
        available: comparisonSnapshot?.value !== undefined },
        () => comparisonSnapshot?.value === undefined ? undefined : projectUsageCostFactTotals(comparisonSnapshot.value.costFacts ?? []));
      const projections: UsagePageProjections = { accountingReadAtMs: snapshot?.readAtMs, calendar, howYouWork: detailFacts, coach: coachFacts, work: workFacts, mergedOutcomes: mergedFacts, sessionToMerge,
        planInsights, costFactTotals, comparisonCostFactTotals };
      const slice: ProjectedUsageSlice = {
        key, requestedQuery: query, shownQuery: query,
        [usagePageProjections]: admitted && Object.entries(projections).every(([field, value]) => admitted[field as keyof UsagePageProjections] === value) ? admitted : projections,
        ...(snapshot?.value === undefined ? {} : { accounting: projectSourceLocations(snapshot.value), costFactTotals: costFactTotals.value }),
        planInsights: planInsights.value,
        ...quotaFields,
        ...(detailProjection === undefined ? {} : { howYouWork: detailProjection }),
        ...(coachFacts.value === undefined ? {} : { coach: coachFacts.value }),
        ...(comparisonQuery ? { comparison: { query: comparisonQuery, source: comparisonSource,
          ...(comparisonSnapshot?.value === undefined ? {} : { accounting: projectSourceLocations(comparisonSnapshot.value), costFactTotals: comparisonCostFactTotals.value }) } } : {}),
        ...(workProjection === undefined ? {} : { work: workProjection }),
        ...(workSummary === undefined ? {} : { workSummary }),
        ...(publicProfileEvidence === undefined ? {} : { publicProfileEvidence }),
        ...(mergedFacts.value === undefined ? {} : { mergedOutcomes: mergedFacts.value }),
        sources,
        // Qualified phases describe the observations behind the base source,
        // whose own status owns whether this query is still reading.
        pending: sources.some(source => !isUsageDetailPhase(source) && isUsageQuerySourceOutstanding(query, source))
          || (comparisonQuery !== null && isUsageQuerySourceOutstanding(query, comparisonSource)),
      };
      return slice;
    };
    return coachFacts instanceof Promise ? coachFacts.then(projectSlice) : projectSlice(coachFacts);
  });
  const retainResults = (resolved: ProjectedUsageSlice[]) =>
    retainUsageQueryResultReferences({ v: 1, results: resolved }, input.projectionPrevious ?? input.previous);
  return results.every((slice): slice is ProjectedUsageSlice => !(slice instanceof Promise))
    ? retainResults(results) : Promise.all(results).then(retainResults);
}

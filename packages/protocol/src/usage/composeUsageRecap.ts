import type { UsageQueryResultSlice } from './resolveUsagePageAggregation.js';
import { resolveUsageQueryPeriod } from '../inputs/usageQuery.js';
import { isUsageCostPartial, projectUsagePageCost } from './usageCostFacts.js';
import { projectUsageCostFactTotals } from './usageCostFactTotals.js';
import { summarizeUsageExecutionSources } from './usageSourceSummary.js';
import { readUsageStreak, resolveUsageAccountingDayStreaks } from './usageActivitySummary.js';
import { resolveUsageMeasuredTokens } from './usageAggregation.js';
import { UsageRecapComposeResultSchema, USAGE_RECAP_FIELDS,
  type UsageRecapPrivateComposeInput, type UsageRecapComposeResult, type UsageRecapFacts } from './usageRecap.js';

/** Project schema-admitted input and its correlated read, admitted by the Usage Action owner. */
export function composeUsageRecap(args: Readonly<{
  input: UsageRecapPrivateComposeInput;
  snapshot: UsageQueryResultSlice;
}>): UsageRecapComposeResult {
  const { input, snapshot } = args;
  const key = snapshot.key;
  const accounting = snapshot.accounting;
  if (!accounting) return { kind: 'unavailable', reason: 'accounting_unavailable' };
  // Compact accounting retains observations even when optional coverage has no bounds.
  const witnessedPeriod: ReturnType<typeof resolveUsageQueryPeriod> = 'relative' in input.query.period
    ? accounting.coverage?.range ?? {}
    : { ...input.query.period, endMs: input.query.period.endMs ?? accounting.coverage?.range.endMs
      ?? accounting.summary?.observationRange?.endMs };
  const endMs = witnessedPeriod.endMs;
  if (endMs === undefined) return { kind: 'unavailable', reason: 'period_unavailable' };
  const requestedPeriod = resolveUsageQueryPeriod(input.query, endMs);
  const startMs = requestedPeriod.startMs === undefined
    ? accounting.coverage?.range.startMs ?? 0 : witnessedPeriod.startMs;
  if (startMs === undefined || endMs < startMs) return { kind: 'unavailable', reason: 'period_unavailable' };
  const selectedFields = USAGE_RECAP_FIELDS.filter(field => input.selectedFields.includes(field));
  const selected = new Set(selectedFields);
  const facts: UsageRecapFacts = {};
  if (selected.has('tokens')) facts.tokens = accounting.totals.tokens;
  const days = resolveUsageAccountingDayStreaks(accounting, Date.now(), input.query.timeZoneOffsetMinutes);
  if (selected.has('activeDays') && days.activeDays !== null) facts.activeDays = days.activeDays;
  if (selected.has('streak')) {
    const streak = readUsageStreak(days.longestStreakDays, accounting.coverage);
    if (streak) facts.streak = { longestDays: streak.days };
  }
  for (const [field, dimension] of [['modelMix', 'model'], ['agentMix', 'agent']] as const) {
    const rows = accounting.breakdowns?.[dimension];
    if (selected.has(field) && rows) facts[field] = rows.map(row => {
      const measured = resolveUsageMeasuredTokens(row.tokens);
      return { tokens: measured.total, ...(measured.fromParts ? { tokensFromParts: true as const } : {}), events: row.eventCount,
        ...(dimension === 'agent' && row.key ? { agentId: row.key } : {}),
        ...(selected.has('names') && row.label ? { name: row.label } : {}) };
    });
  }
  if (selected.has('cache')) facts.cache = { readTokens: accounting.totals.tokens.cacheRead, writeTokens: accounting.totals.tokens.cacheWrite };
  if (selected.has('rhythm') && accounting.activity?.calendarDays && accounting.activity.weekdayHourBuckets) {
    facts.rhythm = { calendarDays: accounting.activity.calendarDays, weekdayHourBuckets: accounting.activity.weekdayHourBuckets };
  }
  const intervals = snapshot.howYouWork?.intervals;
  const sameIntervalPeriod = intervals?.period.startMs === startMs && intervals.period.endMs === endMs
    && intervals.timeZoneOffsetMinutes === input.query.timeZoneOffsetMinutes;
  if (selected.has('parallel') && intervals && sameIntervalPeriod) facts.parallel = {
    sumAgentMs: intervals.agentTimeMs, unionElapsedMs: intervals.elapsedBusyMs, maximumConcurrency: intervals.maxParallel,
  };
  const nightShift = snapshot.howYouWork?.nightShift;
  if (selected.has('night') && nightShift && (!intervals || sameIntervalPeriod)) facts.night = nightShift;
  const workSummary = snapshot.workSummary;
  const { contributionCount, allocatedContributionCount } = workSummary ?? {};
  const work = workSummary?.pullRequestsRead === true || (allocatedContributionCount ?? 0) > 0
    ? snapshot.work : undefined;
  if (selected.has('work') && work && contributionCount !== undefined && allocatedContributionCount !== undefined) {
    facts.work = { linkedOutcomes: work.outcomes.length, allocatedContributions: allocatedContributionCount,
      unallocatedContributions: contributionCount - allocatedContributionCount };
  }
  const coach = snapshot.coach;
  const coachFindings = selected.has('coach') && coach?.queryKey === key
    && coach.period.startMs === startMs && coach.period.endMs === endMs
    ? coach.findings.filter(row => row.coverage !== 'unknown' && row.evidence.length > 0) : [];
  if (coachFindings.length > 0) facts.coach = { findings: coachFindings.map(row => ({
    detectorId: row.detectorId, evidenceCount: row.evidence.length,
  })) };
  if (selected.has('highlights')) {
    facts.highlights = [];
    const peak = accounting.series?.reduce<{ row: NonNullable<typeof accounting.series>[number]; measured: ReturnType<typeof resolveUsageMeasuredTokens> } | undefined>((current, row) => {
      const measured = resolveUsageMeasuredTokens(row.tokens);
      return measured.total !== null && measured.total > 0 && (!current || measured.total > current.measured.total!) ? { row, measured } : current;
    }, undefined);
    if (peak) facts.highlights.push({ kind: 'observed_peak', bucketStartMs: peak.row.bucketStartMs, bucketEndMs: peak.row.bucketEndMs, tokens: peak.measured.total,
      ...(peak.measured.fromParts ? { tokensFromParts: true } : {}) });
    if (work?.outcomes.length) facts.highlights.push({ kind: 'linked_outcomes', count: work.outcomes.length });
  }
  if (selected.has('dollars')) {
    const cost = projectUsagePageCost(accounting, input.query.costBasis);
    // Reuse both cost owners: scoped selection and kind/currency comparison totals.
    // Private producer/pricing identities never enter a share result.
    if (cost.amountUsd !== null || accounting.costFacts?.length) facts.dollars = { basis: input.query.costBasis,
      selected: cost.selection && cost.amountUsd !== null ? { kind: cost.selection.kind,
        currency: cost.selection.currency, amountUsd: cost.amountUsd,
        ...(isUsageCostPartial(cost.accounting.totals.cost, cost.selection) ? { partial: true as const } : {}) } : null,
      facts: projectUsageCostFactTotals(accounting.costFacts ?? []).map(({ sources: _sources, ...fact }) => fact) };
  }
  const coverage = accounting.coverage;
  const accountingCoverage = coverage ? (({ sources: _sources, ...value }) => value)(coverage) : null;
  const source = snapshot.sources.find(row => row.source === 'accounting');
  const execution = accounting.summary?.execution ?? summarizeUsageExecutionSources(accounting.contributions, { includeContributions: false });
  return UsageRecapComposeResultSchema.parse({ kind: 'composed', v: 1, style: input.style, format: input.format,
    sourceSelection: input.sourceSelection,
    selectedFields, unavailableFields: selectedFields.filter(field => field !== 'names' && !(field in facts)),
    period: { startMs, endMs, timeZoneOffsetMinutes: input.query.timeZoneOffsetMinutes }, asOfMs: source?.asOfMs ?? null,
    coverage: { accounting: accountingCoverage,
      execution: { status: execution.coverage },
      sourceCoverage: coverage?.sources.map(row => ({ status: row.status, eventCount: row.eventCount, historyComplete: row.historyComplete ?? null,
        ...(row.asOfMs === undefined ? {} : { asOfMs: row.asOfMs }) })) ?? [],
      sourceStatuses: snapshot.sources.map(row => ({ status: row.status, ...(row.asOfMs === undefined ? {} : { asOfMs: row.asOfMs }) })), pending: snapshot.pending,
      ...(facts.night && snapshot.howYouWork ? { night: { detailStatus: snapshot.howYouWork.detailStatus } } : {}),
      ...(facts.coach && coach ? { coach: { currentness: coach.currentness, asOfMs: coach.asOfMs,
        findings: coachFindings.map(row => row.coverage) } } : {}),
      ...(intervals && sameIntervalPeriod && (selected.has('parallel') || selected.has('night')) ? {
        intervals: { method: intervals.method, status: intervals.coverage, detailStatus: snapshot.howYouWork?.detailStatus,
          unknownEndCount: intervals.unknownEndCount, invalidIntervalCount: intervals.invalidIntervalCount },
      } : {}) }, facts });
}

import type {
  HappierSeries, HappierSeriesPoint, UsageAgentShare, UsageDayModel, UsageRunLengthModel, UsageScoreModel, UsageShippedModel, UsageSkyDay, UsageSkyModel,
  UsageSteeringTideModel, UsageConstellationModel, UsageRiverModel, UsageWeekHourModel, UsageDaylightModel, UsagePortraitModel,
} from '@happier-dev/plugin-ui/presentation';
import type { UsageHowYouWork } from '@happier-dev/protocol/usage/resolveUsageHowYouWork';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { resolveUsageAccountingDayStreaks, resolveUsageDayStreaks, readUsageStreak, projectUsageOrdinalLevels } from '@happier-dev/protocol/usage/usageActivitySummary';
import { compareUsageMeasurementsDescending } from '@happier-dev/protocol/usage/usageAggregation';
import { resolveUsageCalendarInstant, resolveUsageBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import { isUsageNightHour, mergeUsageWorkIntervalSegments, summarizeUsageConcurrency } from '@happier-dev/protocol/usage/usageWorkIntervals';
import { UsagePresentationMetricSchema, type UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageChartMetric } from './usageChartHost';
import type { UsageCalendarRange } from '@/sync/domains/usage/usageCalendarPresentation';
import { countUsageChartCalendarDates, projectUsageRiverWeekRange } from '@happier-dev/plugin-ui/components';
import { projectUsageCalendarArtModel } from '@happier-dev/plugin-ui/components';
import type { UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { UsagePageCostSelection } from '@happier-dev/protocol/usage/usageCostFacts';
import { agentIdFromEngineKey } from '@happier-dev/protocol/usage/usageFilterOptions';
import { projectUsageTimelineCosts } from '../usageTimelineCosts';
import { type UsageCalendarArtModel, type UsageMoonsModel, type UsageProjectsModel, type UsageAtmosphereModel, type UsageGalaxyModel } from '@happier-dev/plugin-ui/presentation';

/**
 * Private Usage → chart body models. Every figure comes from its canonical owner in the admitted slice
 * (`howYouWork.agentCalendar`, `intervals`, `steering`, `runLengths`, `collaboration`, `mergedOutcomes`); these
 * adapters only place and label them. A fact the owner does not supply stays null/unknown, never zero.
 */

/** The Agent calendar owner's result as the query carries it. */
export type UsageAgentCalendar = NonNullable<UsageHowYouWork['agentCalendar']>;
export type UsagePlanetFamilyModels = Readonly<{
  calendarArt: UsageCalendarArtModel;
  moons: UsageMoonsModel;
  projects: UsageProjectsModel;
  atmosphere: UsageAtmosphereModel | null;
  galaxy: UsageGalaxyModel | null;
}>;

/** Private producer over the canonical admitted Usage facts, using the same finite art models. */
export function projectUsagePlanetFamilyModels(calendar: UsageAgentCalendar, slice: UsageQueryResultSlice | null,
  referenceMs: number, projects?: UsageProjectsModel['links']): UsagePlanetFamilyModels {
  const period = { ...calendar.period, timeZoneOffsetMinutes: calendar.timeZoneOffsetMinutes };
  const byDate = new Map(calendar.days.map(day => [day.date, day.totals.eventCount]));
  const dates = periodDates(calendar);
  const observations = dates.map(date => ({ date, eventCount: byDate.has(date) ? byDate.get(date)!
    : calendar.coverage.accounting === 'complete_for_supplied_facts' ? 0 : null }));
  const levels = projectUsageOrdinalLevels(observations.map(day => day.eventCount));
  const streaks = resolveUsageDayStreaks({ days: observations, referenceMs, timeZoneOffsetMinutes: calendar.timeZoneOffsetMinutes,
    range: calendar.period, coverage: calendar.coverage.accounting === 'complete_for_supplied_facts' ? 'complete' : 'partial' });
  const known = observations.some(day => day.eventCount !== null);
  const calendarArt = projectUsageCalendarArtModel({ period,
    days: observations.map((day, index) => ({ date: day.date, level: levels[index]! })),
    ...(known && streaks.currentStreakDays !== null ? { currentStreakDays: streaks.currentStreakDays } : {}),
    ...(known && streaks.longestStreakDays !== null ? { bestStreakDays: streaks.longestStreakDays } : {}),
  });
  return { calendarArt,
    moons: { agents: projectUsageAgentShares(calendar, 'tokens'), periodDays: calendarArt.days.length },
    // A private Project label or allocation is not an SCM-admitted public link.
    projects: { links: projects ?? null },
    atmosphere: calendar.coverage.busy === 'unavailable' ? null : { period, weeks: calendar.weeklyPeakParallel.map(week => ({
      startMs: week.startMs, endMs: week.endMs, peak: week.peak, coverage: { status: week.coverage, method: 'runtime' },
    })), ...(slice?.howYouWork?.intervals ? {
      peakParallel: slice.howYouWork.intervals.maxParallel,
      ...(calendar.coverage.busy === 'partial' ? { peakParallelPartial: true } : {}),
    } : {}) },
    galaxy: slice ? projectUsageRunLengthModel(slice) : null,
  };
}
type CalendarBucket = UsageAgentCalendar['days'][number];
type CalendarMetrics = CalendarBucket['totals'];
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const METRIC_FIELDS = { tokens: 'tokens', cost: 'cost', sessions: 'sessions', busy: 'busyMs', steering: 'steeringCount', peakParallel: 'peakParallel' } as const;

type UsageChartCostUnit = Readonly<{ currency: string | null }>;

/** The period's selected cost supplies the comparable unit for charts and records. */
function readUsageCalendarCurrency(calendar: UsageAgentCalendar, metric: UsageChartMetric): string | null {
  return metric === 'cost' ? calendar.periodSummary.totals.cost?.currency ?? null : null;
}

function readUsageCalendarMetric(metrics: CalendarMetrics, metric: UsageChartMetric, currency: string | null): number | null {
  if (metric === 'cost') return metrics.cost && metrics.cost.currency === currency ? metrics.cost.amountUsd : null;
  return metrics[METRIC_FIELDS[metric]];
}

function isPartialUsageCalendarMetric(metrics: CalendarMetrics, metric: UsageChartMetric): boolean {
  return metric === 'cost' && metrics.cost?.partial === true;
}

/** Normalizes the query's presentation metric to a chart measure (an unknown value is never read as tokens). */
export function resolveUsageChartMetric(metric: string | undefined, fallback: UsageChartMetric): UsageChartMetric {
  const result = UsagePresentationMetricSchema.safeParse(metric);
  return result.success ? result.data : fallback;
}

/** Every calendar date of the owner's period, oldest first (the owner lists only days it has facts for). */
function periodDates(calendar: UsageAgentCalendar): string[] {
  const dates: string[] = [];
  const offset = calendar.timeZoneOffsetMinutes;
  const first = resolveUsageCalendarInstant(calendar.period.startMs, offset);
  for (let start = first.bucketStartMs; start < calendar.period.endMs; start += DAY_MS) dates.push(resolveUsageCalendarInstant(start, offset).date);
  return dates;
}

/** A fixed end closes the range. A rolling read's exclusive endpoint only identifies the last admitted bucket. */
function runningUsageBucketStart(range: UsageCalendarRange, referenceMs: number, period: UsageQuery['period']): number | null {
  if (period.endMs !== undefined && period.endMs < referenceMs) return null;
  const { granularity, timeZoneOffsetMinutes, endMs } = range;
  const last = resolveUsageBucketBounds(granularity, endMs - 1, timeZoneOffsetMinutes);
  const current = resolveUsageBucketBounds(granularity, referenceMs, timeZoneOffsetMinutes);
  return last.bucketStartMs === current.bucketStartMs ? current.bucketStartMs : null;
}

/** Use the priced portion when it identifies a leader, just as the Daily amount uses that portion. */
function projectUsageSkyCostLeader(costs: ReadonlyMap<string, number | null> | undefined): UsageSkyDay['leader'] {
  if (!costs?.size) return null;
  const maximum = Math.max(0, ...[...costs.values()].map(amount => amount ?? 0));
  if (maximum === 0) return null;
  const winners = [...costs].flatMap(([key, amount]) => amount === maximum ? [key] : []);
  const [first, second, ...rest] = winners.filter(key => key !== 'unknown');
  if (first && second) return { kind: 'tie', agentIds: [first, second, ...rest] };
  return first && winners.length === 1 ? { kind: 'agent', agentId: first } : { kind: 'unknown' };
}

export function projectUsageSkyModel(
  calendar: UsageAgentCalendar,
  metric: UsageChartMetric,
  colourBy: 'intensity' | 'leadingAgent',
  referenceMs: number,
  period: UsageQuery['period'],
  costTimeline?: Readonly<{ timeline: UsageAnalyticsQueryResponse['engineTimeline']; selection: UsagePageCostSelection | null }>,
  accounting?: UsageQueryResultSlice['accounting'],
): UsageSkyModel & UsageChartCostUnit & Readonly<{ streakLowerBound?: true }> {
  const currency = readUsageCalendarCurrency(calendar, metric);
  const byDate = new Map(calendar.days.map((bucket) => [bucket.date, bucket]));
  const dates = periodDates(calendar);
  const field = METRIC_FIELDS[metric];
  const costByDate = currency !== null && colourBy === 'leadingAgent' && costTimeline?.selection?.currency === currency
    ? new Map(costTimeline.timeline?.map(bucket => [
      resolveUsageCalendarInstant(bucket.bucketStartMs, calendar.timeZoneOffsetMinutes).date,
      projectUsageTimelineCosts(bucket, costTimeline.selection, agentIdFromEngineKey).amounts,
    ] as const)) : null;
  const runningStart = runningUsageBucketStart({
    ...calendar.period, granularity: 'day', timeZoneOffsetMinutes: calendar.timeZoneOffsetMinutes,
  }, referenceMs, period);
  const running = runningStart === null ? null : resolveUsageCalendarInstant(runningStart, calendar.timeZoneOffsetMinutes).date;
  const days: UsageSkyDay[] = dates.map((date) => {
    const bucket = byDate.get(date);
    if (!bucket) return { date, state: emptyCalendarMetric(calendar, metric) === 0 ? 'inactive' : 'unknown' };
    const value = readUsageCalendarMetric(bucket.totals, metric, currency);
    if (value === null) return { date, state: 'unknown' };
    const incomplete = isPartialUsageCalendarMetric(bucket.totals, metric);
    if (value <= 0) return incomplete ? { date, state: 'unknown' } : { date, state: 'inactive', value: 0 };
    const leader = bucket.leaders[field];
    return { date, state: 'active', value, ...(incomplete ? { incomplete: true } : {}), ...(date === running ? { partial: true } : {}),
      leader: costByDate ? projectUsageSkyCostLeader(costByDate.get(date))
        : leader.status === 'leading' && leader.agentIds[0] ? { kind: 'agent', agentId: leader.agentIds[0] }
          : leader.status === 'tied' && leader.agentIds.length >= 2 ? { kind: 'tie', agentIds: [leader.agentIds[0]!, leader.agentIds[1]!, ...leader.agentIds.slice(2)] }
          : leader.status === 'unattributed' || (leader.status === 'tied' && leader.agentIds.length < 2) ? { kind: 'unknown' } : null };
  });
  const streaks = readCalendarUsageDayStreaks(calendar, referenceMs, accounting);
  const asRun = (count: number | null, range?: NonNullable<typeof streaks.longestRange>): UsageSkyModel['best'] => {
    if (!count) return null;
    // Keep the usage streak in words when the selected measure cannot draw all its days.
    if (!range || days.filter(day => day.state === 'active' && day.date >= range.startDate && day.date <= range.endDate).length !== count) {
      return { days: count };
    }
    return { days: count, startDate: range.startDate, endDate: range.endDate };
  };
  const best = asRun(streaks.longestStreakDays, streaks.longestRange);
  const current = streaks.longestRange?.ongoing && best ? best : asRun(streaks.currentStreakDays);
  // Asked for leaders but none is known: the sky draws intensity, so the model says so for its caption (USAGE-ACCEPT 1118 #19).
  const drawnColourBy = colourBy === 'leadingAgent' && days.some((day) => day.leader != null) ? 'leadingAgent' : 'intensity';
  const streak = readUsageStreak(streaks.longestStreakDays, accounting?.coverage ?? streaks.coverage);
  return { encoding: 'amount', currency, days, colourBy: drawnColourBy, best, current,
    ...(streak?.bound === 'at_least' ? { streakLowerBound: true } : {}) };
}

/**
 * The period's unread end (today before its first reading lands: some series unknown, none above zero) is left off the
 * flow. Drawn, a stacked area ends in a vertical cut where one series is unknown while its neighbours fall to zero
 * (USAGE-ACCEPT #18). A measured zero day with every series read stays. The buckets before anything was recorded (a
 * Year whose history starts in October) are left off the front, so the flow spans the stretch it can draw; the daily
 * bars keep the whole period with its unrecorded weeks marked.
 */
export function trimUsageFlowUnreadTail<Series extends Readonly<{ points: readonly Readonly<{ y: number | null }>[] }>>(series: readonly Series[]): Series[] {
  const length = Math.max(0, ...series.map(entry => entry.points.length));
  let end = length;
  while (end > 2) {
    const at = series.map(entry => entry.points[end - 1]?.y ?? null);
    if (!at.some(value => value === null) || at.some(value => value !== null && value > 0)) break;
    end -= 1;
  }
  let start = 0;
  while (end - start > 2 && series.every(entry => (entry.points[start]?.y ?? null) === null)) start += 1;
  return start === 0 && end === length ? [...series] : series.map(entry => ({ ...entry, points: entry.points.slice(start, end) }) as Series);
}

type UsageFlowPoint = HappierSeriesPoint & Pick<UsageSkyDay, 'partial'>;
type UsageFlowSeries = Omit<HappierSeries, 'points'> & Readonly<{ points: readonly UsageFlowPoint[] }>;

export function projectUsageFlowModel(
  series: readonly HappierSeries[],
  range: UsageCalendarRange | null,
  referenceMs: number,
  timeUnitMs: number,
  period: UsageQuery['period'],
): Readonly<{ drawn: readonly UsageFlowSeries[]; trailingReading: readonly UsageFlowSeries[] | null }> {
  const trimmed = trimUsageFlowUnreadTail(series);
  const running = range ? runningUsageBucketStart(range, referenceMs, period) : null;
  if (running === null) return { drawn: trimmed, trailingReading: null };

  const isRunning = (point: HappierSeriesPoint | undefined) =>
    typeof point?.x === 'number' && point.x * timeUnitMs === running;
  // Remove the last bucket from the area. It keeps its admitted values, including a zero beside an unknown series.
  const drawn = trimmed.map(entry => isRunning(entry.points.at(-1)) ? { ...entry, points: entry.points.slice(0, -1) } : entry);
  const reading = series.map(entry => {
    const point = entry.points.at(-1);
    return { ...entry, points: point && isRunning(point) ? [{ ...point, partial: true }] : [] } satisfies UsageFlowSeries;
  });
  if (!reading.some(entry => entry.points[0]?.y != null)) return { drawn, trailingReading: null };
  // Before the first complete reading, the shared chart draws the admitted running reading as a lone mark.
  if (!drawn.some(entry => entry.points.some(point => point.y != null))) return { drawn: reading, trailingReading: null };
  return { drawn, trailingReading: reading };
}

export function readUsageCalendarMetricCoverage(coverage: UsageAgentCalendar['coverage'], metric: UsageChartMetric) {
  return metric === 'busy' || metric === 'peakParallel' ? coverage.busy
    : metric === 'steering' ? coverage.steering : coverage.accounting;
}

function emptyCalendarMetric(calendar: UsageAgentCalendar, metric: UsageChartMetric): number | null {
  // Complete absence proves no recorded quantity, but does not supply a monetary basis.
  return readUsageCalendarMetricCoverage(calendar.coverage, metric) === 'complete_for_supplied_facts' && metric !== 'cost' ? 0 : null;
}

/** Monday-first 7×24; the canonical owner already resolves each measure's reduction and coverage. */
export function projectUsageWeekHours(calendar: UsageAgentCalendar, metric: UsageChartMetric): (UsageWeekHourModel & UsageChartCostUnit) | null {
  const currency = readUsageCalendarCurrency(calendar, metric);
  const empty = emptyCalendarMetric(calendar, metric);
  const grid = Array.from({ length: 7 }, () => Array.from<number | null>({ length: 24 }).fill(empty));
  const peakIneligibleCells: (readonly [weekday: number, hour: number])[] = [];
  let known = empty === 0;
  for (const bucket of calendar.weekdayHourBuckets) {
    const value = readUsageCalendarMetric(bucket.totals, metric, currency);
    if (value !== null) known = true;
    const row = (bucket.weekday + 6) % 7;
    grid[row]![bucket.hour] = value;
    if (isPartialUsageCalendarMetric(bucket.totals, metric)) peakIneligibleCells.push([row, bucket.hour]);
  }
  return known ? { encoding: 'amount', currency, grid, ...(peakIneligibleCells.length ? { peakIneligibleCells } : {}) } : null;
}

export function projectUsageDaylight(calendar: UsageAgentCalendar, metric: UsageChartMetric, slice: UsageQueryResultSlice): (UsageDaylightModel & UsageChartCostUnit) | null {
  const currency = readUsageCalendarCurrency(calendar, metric);
  const empty = emptyCalendarMetric(calendar, metric);
  const hours = Array.from<number | null>({ length: 24 }).fill(empty);
  const peakIneligibleHours: number[] = [];
  let known = empty === 0;
  for (const bucket of calendar.hourOfDayBuckets) {
    const value = readUsageCalendarMetric(bucket.totals, metric, currency);
    if (value !== null) known = true;
    hours[bucket.hour] = value;
    if (isPartialUsageCalendarMetric(bucket.totals, metric)) peakIneligibleHours.push(bucket.hour);
  }
  if (!known) return null;
  const window = slice.howYouWork?.nightShift ?? null;
  // Keep the private observed Agent-time share on the same basis as these columns,
  // not the separate elapsed busy union. Public Q17 retains its recorded-activity owner.
  let busyTotal: number | null = 0;
  let nightBusy = 0;
  if (metric === 'busy') for (const bucket of calendar.hourOfDayBuckets) {
    const amount = bucket.totals.busyMs;
    if (amount === null) { busyTotal = null; break; }
    busyTotal += amount;
    if (window && isUsageNightHour(bucket.hour, window)) nightBusy += amount;
  }
  const share = window && busyTotal !== null && busyTotal > 0 ? nightBusy / busyTotal : null;
  return { encoding: 'amount', currency, hours, night: window ? { fromHour: window.startHour, toHour: window.endHour, share } : null,
    ...(peakIneligibleHours.length ? { peakIneligibleHours } : {}) };
}

/** Use the chosen day, the highest witnessed peak, or the last day with a recorded wait. */
export function resolveUsageChartDay(calendar: UsageAgentCalendar, day: string | undefined,
  intervals?: UsageHowYouWork['intervals']): CalendarBucket | null {
  if (day) return calendar.days.find((bucket) => bucket.date === day) ?? null;
  let best: CalendarBucket | null = null;
  for (const bucket of calendar.days) if ((bucket.totals.peakParallel ?? 0) > (best?.totals.peakParallel ?? 0)) best = bucket;
  if (best) return best;

  let latestWaitEnd: number | undefined;
  for (const lane of intervals?.lanes ?? []) {
    for (const wait of lane.waits) latestWaitEnd = Math.max(latestWaitEnd ?? wait.endMs, wait.endMs);
  }
  const end = latestWaitEnd;
  // An interval ending on the date boundary belongs to the day before that boundary.
  return end === undefined ? null : calendar.days.find(bucket => bucket.startMs < end && end <= bucket.endMs) ?? null;
}

/** Render the one-day query that produced the shown slice, even while a later edit is loading. */
export function projectUsageMachineTimelineDay(slice: UsageQueryResultSlice) {
  const work = slice.howYouWork;
  const today = work?.detailStatus === 'unknown' ? null : work?.todayInParallel ?? null;
  const { period, timeZoneOffsetMinutes } = slice.shownQuery;
  if (period.startMs !== undefined) {
    const bucket = resolveUsageCalendarInstant(period.startMs, timeZoneOffsetMinutes);
    if (period.startMs === bucket.bucketStartMs && period.endMs === bucket.bucketEndMs && today?.date !== bucket.date) {
      const intervals = work?.intervals;
      if (!intervals) return { day: null, historicalDate: bucket.date };
      const { agentTimeMs, elapsedBusyMs, parallelBusyMs, maxParallel } = intervals;
      return { day: { ...intervals.period, agentTimeMs, elapsedBusyMs, parallelBusyMs, maxParallel }, historicalDate: bucket.date };
    }
  }
  return { day: today, historicalDate: null };
}

const DAY_BINS = 96;
export function projectUsageDayModel(slice: UsageQueryResultSlice, bucket: CalendarBucket): UsageDayModel | null {
  const lanes = slice.howYouWork?.intervals?.lanes;
  if (!lanes) return null;
  const dayStartMs = resolveUsageCalendarInstant(bucket.startMs, slice.shownQuery.timeZoneOffsetMinutes).bucketStartMs;
  const hourOf = (ms: number) => Math.max(0, Math.min(24, (ms - dayStartMs) / HOUR_MS));
  const byAgent = new Map<string | null, { spans: { fromHour: number; toHour: number; waits: [number, number][] }[] }>();
  // The canonical interval owner already took the waits out of these spans.
  const working: { agentId: string | null; startMs: number; endMs: number }[] = [];
  for (const lane of lanes) {
    for (const span of lane.busy) {
      if (span.endMs <= bucket.startMs || span.startMs >= bucket.endMs) continue;
      const entry = byAgent.get(lane.agentId) ?? { spans: [] };
      entry.spans.push({ fromHour: hourOf(span.startMs), toHour: hourOf(span.endMs), waits: [] });
      byAgent.set(lane.agentId, entry);
      working.push({ agentId: lane.agentId, startMs: Math.max(span.startMs, bucket.startMs), endMs: Math.min(span.endMs, bucket.endMs) });
    }
    // The canonical interval owner subtracts waits from busy time. Retain those witnessed spans
    // separately for the hatch, without putting them back in concurrency or Agent-time totals.
    for (const wait of lane.waits) {
      if (wait.endMs <= bucket.startMs || wait.startMs >= bucket.endMs) continue;
      const entry = byAgent.get(lane.agentId) ?? { spans: [] };
      const fromHour = hourOf(wait.startMs), toHour = hourOf(wait.endMs);
      entry.spans.push({ fromHour, toHour, waits: [[fromHour, toHour]] });
      byAgent.set(lane.agentId, entry);
    }
  }
  // The line's quarter-hours and the peak come from the one concurrency owner: each quarter shows its highest count, so
  // a short overlap raises the line to the peak's own figure.
  const concurrencyWithin = (startMs: number, endMs: number) => summarizeUsageConcurrency(working.flatMap(span => {
    const from = Math.max(span.startMs, startMs), to = Math.min(span.endMs, endMs);
    return to > from ? [{ startMs: from, endMs: to }] : [];
  }));
  const binMs = DAY_MS / DAY_BINS;
  const atOnce = Array.from({ length: DAY_BINS }, (_, bin) =>
    concurrencyWithin(dayStartMs + bin * binMs, dayStartMs + (bin + 1) * binMs).maxParallel);
  const concurrency = concurrencyWithin(bucket.startMs, bucket.endMs);
  const peakCount = concurrency.maxParallel;
  const peakAtMs = concurrency.peakAtMs ?? bucket.startMs;
  const peakBy = new Map<string | null, number>();
  for (const span of working) if (peakAtMs >= span.startMs && peakAtMs < span.endMs) peakBy.set(span.agentId, (peakBy.get(span.agentId) ?? 0) + 1);
  const agentTime = new Map(bucket.agents.map(entry => [entry.agentId, entry.metrics.busyMs ?? 0] as const));
  return {
    date: bucket.date,
    lanes: [...byAgent.entries()].map(([agentId, entry]) => ({ agentId, spans: entry.spans, agentTimeMs: agentTime.get(agentId) ?? 0 }))
      .sort((a, b) => b.agentTimeMs - a.agentTimeMs),
    atOnce,
    peak: { count: peakCount, atHour: hourOf(peakAtMs), byAgent: [...peakBy.entries()].map(([agentId, count]) => ({ agentId, count })).sort((a, b) => b.count - a.count) },
    waitCount: [...byAgent.values()].reduce((sum, entry) => sum + entry.spans.reduce((inner, span) => inner + span.waits.length, 0), 0),
  };
}

/** A short period keeps its dates; a longer one shows its busiest calendar week (lab `u3ens-A` Score), the later of equals. */
export function projectUsageScoreModel(calendar: UsageAgentCalendar, day: string | undefined, intervals?: UsageHowYouWork['intervals']): (UsageScoreModel & {
  dayCount: number; busiestWeek: boolean; endDate: string;
  /** All Agents' time over the shown days: Sessions side by side add up. */
  agentMinutes: number;
  /** Each hour is the time its Agent was busy in it (at most 60 minutes), not its parallel Sessions added up. */
  busyInHour: boolean;
}) | null {
  const offset = calendar.timeZoneOffsetMinutes;
  const selected = day === undefined ? null : calendar.days.find(bucket => bucket.date === day);
  if (selected === undefined) return null;
  // Seven rolling days may touch eight dates: they are drawn as they are.
  const busiestWeek = selected === null && calendar.period.endMs - calendar.period.startMs > 7 * DAY_MS;
  const shownWeek = !busiestWeek ? selected : calendar.weeks.reduce<UsageAgentCalendar['weeks'][number] | null>((best, week) =>
    (week.totals.busyMs ?? 0) > 0 && (week.totals.busyMs ?? 0) >= (best?.totals.busyMs ?? 0) ? week : best, null) ?? calendar.weeks.at(-1) ?? null;
  if (busiestWeek && !shownWeek) return null;
  const selectedWeek = shownWeek ? resolveUsageBucketBounds('week', shownWeek.startMs, offset) : null;
  const startMs = Math.max(calendar.period.startMs, selectedWeek?.bucketStartMs ?? calendar.period.startMs);
  const endMs = Math.min(calendar.period.endMs, selectedWeek?.bucketEndMs ?? calendar.period.endMs);
  if (endMs <= startMs) return null;
  const firstDayMs = resolveUsageBucketBounds('day', startMs, offset).bucketStartMs;
  const dayCount = Math.ceil((endMs - firstDayMs) / DAY_MS);
  const emptyHours = Array.from({ length: dayCount }, () => Array<number | null>(24).fill(null));
  if (calendar.coverage.busy === 'complete_for_supplied_facts') {
    // Only a full admitted hour proves a zero.
    const firstFullHourMs = firstDayMs + Math.ceil((startMs - firstDayMs) / HOUR_MS) * HOUR_MS;
    for (let instant = firstFullHourMs; instant + HOUR_MS <= endMs; instant += HOUR_MS) {
      const slot = (instant - firstDayMs) / HOUR_MS;
      emptyHours[Math.floor(slot / 24)]![slot % 24] = 0;
    }
  }
  // The witnessed spans the calendar's hours were added up from: side by side Sessions keep an Agent busy once.
  const busyHours = (admits: (agentId: string | null) => boolean) => {
    const hours = emptyHours.map(row => row.slice());
    for (const span of mergeUsageWorkIntervalSegments((intervals?.lanes ?? []).flatMap(lane => admits(lane.agentId) ? lane.busy : []))) {
      for (let cursor = Math.max(span.startMs, startMs); cursor < Math.min(span.endMs, endMs);) {
        const slot = Math.floor((cursor - firstDayMs) / HOUR_MS);
        const until = Math.min(span.endMs, endMs, firstDayMs + (slot + 1) * HOUR_MS);
        const row = hours[Math.floor(slot / 24)]!;
        row[slot % 24] = (row[slot % 24] ?? 0) + (until - cursor) / 60_000;
        cursor = until;
      }
    }
    return hours;
  };
  const rows = new Map<string | null, (number | null)[][]>();
  const put = (dayIndex: number, hour: number, agents: UsageAgentCalendar['hours'][number]['agents']) => {
    for (const entry of agents) {
      if (!entry.metrics.busyMs) continue;
      const hours = rows.get(entry.agentId) ?? emptyHours.map(hours => hours.slice());
      hours[dayIndex]![hour] = entry.metrics.busyMs / 60_000;
      rows.set(entry.agentId, hours);
    }
  };
  for (const bucket of calendar.hours) {
    if (bucket.hour === null || bucket.startMs < startMs || bucket.startMs >= endMs) continue;
    put(Math.floor((bucket.startMs - firstDayMs) / DAY_MS), bucket.hour, bucket.agents);
  }
  if (rows.size === 0) return null;
  const total = (hours: (number | null)[][]) => hours.flat().reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const ranked = [...rows.entries()].sort((a, b) => total(b[1]) - total(a[1])).map(([agentId, agentTime]) => ({ agentId, agentTime,
    busy: busyHours(id => id === agentId) }));
  // Hours without their spans can only be added up; then every hour is, so one key describes them all.
  const busyInHour = ranked.every(row => row.agentTime.every((hours, index) => hours.every((value, hour) => !value || !!row.busy[index]![hour])));
  return { weekStart: resolveUsageCalendarInstant(firstDayMs, offset).date, dayCount, busiestWeek,
    endDate: resolveUsageCalendarInstant(endMs - 1, offset).date, encoding: 'minutes',
    agentMinutes: ranked.reduce((sum, row) => sum + total(row.agentTime), 0), busyInHour,
    rows: ranked.map(row => ({ agentId: row.agentId, hours: busyInHour ? row.busy : row.agentTime })),
    ...(busyInHour ? { combineHours: (agentIds: readonly (string | null)[]) => busyHours(id => agentIds.includes(id)) } : {}) };
}

/** Every member consumes the owner's full-period shares, retaining canonical Unknown attribution. */
export function projectUsageAgentShares(calendar: UsageAgentCalendar, metric: UsageChartMetric,
  formatCoverage?: (status: UsageAgentCalendar['coverage']['accounting']) => UsageAgentShare['coverage']): readonly UsageAgentShare[] {
  const days = new Map(calendar.agentActiveDays.map((entry) => [entry.agentId, entry.days]));
  return calendar.periodSummary.agents.map((entry) => ({
    agentId: entry.agentId,
    share: metric === 'tokens' || metric === 'cost' ? entry.shares[metric] : null,
    activeDays: days.get(entry.agentId) ?? null,
    ...(formatCoverage ? { coverage: formatCoverage(entry.coverage.accounting) } : {}),
  }))
    .sort((a, b) => compareUsageMeasurementsDescending(a.share, b.share));
}

export function projectUsageRiverModel(calendar: UsageAgentCalendar, metric: UsageChartMetric,
  coverage?: UsageRiverModel['coverage']): (UsageRiverModel & UsageChartCostUnit) | null {
  const currency = readUsageCalendarCurrency(calendar, metric);
  const weeks = calendar.weeks.map(week => {
    const total = readUsageCalendarMetric(week.totals, metric, currency);
    const tokenMix = calendar.weeklyAgentMix.find(mix => mix.startMs === week.startMs);
    const measuredShares = metric === 'tokens'
      ? tokenMix?.mix.map(({ agentId, share }) => ({ agentId, share })) ?? []
      : week.agents.flatMap(entry => {
        const value = readUsageCalendarMetric(entry.metrics, metric, currency);
        return value !== null && total !== null && total > 0 ? [{ agentId: entry.agentId, share: value / total }] : [];
      });
    const shares = total !== null && (measuredShares.length || total === 0 && !coverage) ? measuredShares : null;
    return { ...projectUsageRiverWeekRange(week, calendar.timeZoneOffsetMinutes), total, shares };
  });
  return weeks.length >= 2 ? { width: 'amount', currency, weeks, ...(coverage ? { coverage } : {}) } : null;
}

/**
 * Whether the river has a course to draw: two complete weeks, as its empty state says. Two clipped weeks of a short
 * period are one swoop between two points (USAGE-ACCEPT 1121 #11); the daily charts beside it carry those days. A
 * measured empty week is no course either: beside one part week it left a sliver at the plot's edge (VISUAL-344 D12).
 */
export function usageRiverHasShape(model: UsageRiverModel): boolean {
  return model.weeks.filter(week => !week.partial && week.total !== 0).length >= 2;
}

export function readCalendarUsageDayStreaks(calendar: UsageAgentCalendar, referenceMs: number, accounting?: UsageQueryResultSlice['accounting']) {
  const days = accounting?.activity?.calendarDays ?? calendar.days.map(day => ({ date: day.date, eventCount: day.totals.eventCount }));
  return accounting ? resolveUsageAccountingDayStreaks(accounting, referenceMs, calendar.timeZoneOffsetMinutes, days)
    : resolveUsageDayStreaks({ referenceMs, timeZoneOffsetMinutes: calendar.timeZoneOffsetMinutes, range: calendar.period, days,
      coverage: calendar.coverage.accounting === 'complete_for_supplied_facts' ? 'complete' : 'partial' });
}

/** The private portrait consumes the same recorded activity streak as Overview and Recap. */
export function projectUsagePortraitModel(calendar: UsageAgentCalendar, referenceMs: number, accounting?: UsageQueryResultSlice['accounting']):
  UsagePortraitModel & Readonly<{ streakLowerBound?: boolean }> {
  const total = countUsageChartCalendarDates(calendar.period, calendar.timeZoneOffsetMinutes);
  const peakParallel = calendar.periodSummary.totals.peakParallel;
  const streaks = readCalendarUsageDayStreaks(calendar, referenceMs, accounting);
  const coverage = accounting?.coverage ?? streaks.coverage;
  const current = readUsageStreak(streaks.currentStreakDays, coverage);
  const best = readUsageStreak(streaks.longestStreakDays, coverage);
  return {
    ...(streaks.activeDays !== null ? { activeDays: { active: streaks.activeDays, of: total } } : {}),
    ...(peakParallel === null ? {} : { peakParallel }),
    ...(current || best ? { streak: { current: current?.days ?? 0, best: best?.days ?? null } } : {}),
    ...(best?.bound === 'at_least' ? { streakLowerBound: true } : {}),
  };
}

export function projectUsageShippedModel(slice: UsageQueryResultSlice): UsageShippedModel | null {
  const merged = slice.mergedOutcomes;
  if (!merged) return null;
  const { mergedInPeriodCount, undatedMergedCount } = merged;
  if (mergedInPeriodCount === undefined && merged.mergeWeeks.length === 0 && undatedMergedCount === 0) return null;
  const weeks = merged.mergeWeeks.map((week) => ({ start: resolveUsageCalendarInstant(week.bucketStartMs, merged.timeZoneOffsetMinutes).date,
    spines: merged.outcomes.filter((outcome) => outcome.mergedAtMs !== null && outcome.mergedAtMs >= week.bucketStartMs && outcome.mergedAtMs < week.bucketEndMs)
      .map((outcome) => outcome.attribution === 'single' && outcome.leadingAgentIds[0] ? outcome.leadingAgentIds[0] : 'mixed' as const) }));
  return { mode: 'weeks', weeks, undated: undatedMergedCount,
    total: mergedInPeriodCount === undefined ? null : mergedInPeriodCount + undatedMergedCount };
}

const COLLABORATION_KIND = { spawn: 'session', run: 'run', review: 'run', plan: 'run', native: 'native' } as const;
export function projectUsageConstellationModel(slice: UsageQueryResultSlice, shares: readonly UsageAgentShare[]): UsageConstellationModel {
  const summary = slice.howYouWork?.collaboration ?? null;
  const members = new Set(shares.map(share => share.agentId));
  const edges = new Map<string, { from: string; to: string; kind: 'session' | 'run' | 'native'; count: number }>();
  // Reporting, replay and handoff are not collaboration between two Agents (moved or reported work); they are not drawn as edges.
  for (const edge of summary?.edges ?? []) {
    const kind = (COLLABORATION_KIND as Record<string, 'session' | 'run' | 'native' | undefined>)[edge.relation];
    if (!kind || !edge.sourceAgentId || !edge.targetAgentId
      || !members.has(edge.sourceAgentId) || !members.has(edge.targetAgentId)) continue;
    const key = `${edge.sourceAgentId}\u0000${edge.targetAgentId}\u0000${kind}`;
    const entry = edges.get(key) ?? { from: edge.sourceAgentId, to: edge.targetAgentId, kind, count: 0 };
    entry.count += edge.count;
    edges.set(key, entry);
  }
  return { nodes: shares.map(({ agentId, share }) => ({ agentId, share })),
    edges: summary ? [...edges.values()] : null, unknownStarts: summary?.unknownSourceAgentCount ?? 0 };
}

/** Per-Agent rows keep the owner's Agent order with the unnamed member last, as the other Agent charts list it. */
function unknownAgentLast<T extends Readonly<{ agentId: string | null }>>(rows: readonly T[]): T[] {
  return [...rows.filter((row) => row.agentId !== null), ...rows.filter((row) => row.agentId === null)];
}

export function projectUsageSteeringModel(slice: UsageQueryResultSlice): UsageSteeringTideModel | null {
  const steering = slice.howYouWork?.steering;
  if (!steering) return null;
  const night = slice.howYouWork?.nightShift ?? null;
  const hasDeviceEvidence = steering.byAgent.some(({ byAnsweringClient: counts }) =>
    Object.entries(counts).some(([category, count]) => category !== 'unknown' && count > 0));
  return { night: night ? { fromHour: night.startHour, toHour: night.endHour } : null,
    // A member with no busy time, no steer and no phone answer has nothing to draw; it is omitted rather than shown as dashes.
    rows: unknownAgentLast(steering.byAgent.filter((row) => (row.busyMs ?? 0) > 0 || (row.steeringCount ?? 0) > 0
      || row.byAnsweringClient.ios + row.byAnsweringClient.android > 0)).map((row) => {
      const hourly = steering.hourly.filter((entry) => entry.agentId === row.agentId);
      const steersByHour = Array.from<number | null>({ length: 24 }).fill(steering.inputsObserved ? 0 : null);
      const phoneAnswersKnown = hasDeviceEvidence && row.byAnsweringClient.unknown === 0;
      const phoneAnswersByHour = Array.from<number | null>({ length: 24 }).fill(phoneAnswersKnown ? 0 : null);
      for (const entry of hourly) {
        if (entry.steeringCount !== null) steersByHour[entry.hour] = (steersByHour[entry.hour] ?? 0) + entry.steeringCount;
        if (phoneAnswersKnown) phoneAnswersByHour[entry.hour] = (phoneAnswersByHour[entry.hour] ?? 0) + entry.byAnsweringClient.ios + entry.byAnsweringClient.android;
      }
      return { agentId: row.agentId, steersByHour, phoneAnswersByHour, steers: row.steeringCount, busyMs: row.busyMs, perBusyHour: row.steersPerBusyHour,
        phoneAnswers: phoneAnswersKnown ? row.byAnsweringClient.ios + row.byAnsweringClient.android : null };
    }) };
}

/** Whether anyone steered or answered from a phone in the period; busy agents alone are a measured zero, said once. */
export function usageSteeringRecorded(model: UsageSteeringTideModel): boolean {
  return model.rows.some((row) => (row.steers ?? 0) > 0 || (row.phoneAnswers ?? 0) > 0);
}

export function projectUsageRunLengthModel(slice: UsageQueryResultSlice): (UsageRunLengthModel & Readonly<{ sampleCount: number; openCount: number; croppedCount: number }>) | null {
  const runs = slice.howYouWork?.runLengths;
  if (!runs) return null;
  // A member whose every closed turn took no wall time has no length to draw on the run axis; it is omitted like a
  // member with no closed turn, rather than listed as a column of "0 s".
  return { rows: unknownAgentLast(runs.byAgent.filter((row) => (row.durationsMs.at(-1) ?? 0) > 0)).map((row) => ({ agentId: row.agentId, samples: row.sampleCount, medianMs: row.medianMs,
    p90Ms: row.p90Ms, durationsMs: row.durationsMs })), sampleCount: runs.sampleCount, openCount: runs.openCount, croppedCount: runs.croppedCount };
}

export function readUsagePersonalCalendar(slice: UsageQueryResultSlice): UsageAgentCalendar | null {
  const reading = slice.sources.some(source => source.source === 'how_you_work'
    && (source.status === 'pending' || source.status === 'not_loaded'));
  return reading ? null : slice.howYouWork?.agentCalendar ?? null;
}

export type UsageRecordFacts = Readonly<{
  longestStreak: Readonly<{ days: number; startDate: string; endDate: string; ongoing: boolean; bound: 'exact' | 'at_least' }> | null;
  busiestDay: Readonly<{ date: string; value: number }> | null;
  currency: string | null;
  peakParallel: Readonly<{ date: string; count: number }> | null;
  longestClosedTurn: Readonly<{ agentId: string | null; ms: number }> | null;
  mostAgents: Readonly<{ date: string; count: number }> | null;
  mergedPrs: number | null;
}>;

/** In-period observed bests, each read from its owner; a record without an owner fact is omitted, never estimated. */
export function projectUsageRecordFacts(slice: UsageQueryResultSlice, metric: UsageChartMetric, referenceMs: number): UsageRecordFacts | null {
  const calendar = readUsagePersonalCalendar(slice);
  const mergedPrs = slice.workSummary?.mergedInPeriodCount ?? slice.mergedOutcomes?.mergedInPeriodCount ?? null;
  if (!calendar && mergedPrs === null) return null;
  const streaks = calendar ? readCalendarUsageDayStreaks(calendar, referenceMs, slice.accounting) : null;
  const streak = streaks ? readUsageStreak(streaks.longestStreakDays, slice.accounting?.coverage ?? streaks.coverage) : null;
  const currency = calendar ? readUsageCalendarCurrency(calendar, metric) : null;
  let busiest: { date: string; value: number } | null = null;
  let peak: { date: string; count: number } | null = null;
  let most: { date: string; count: number } | null = null;
  for (const bucket of calendar?.days ?? []) {
    const value = readUsageCalendarMetric(bucket.totals, metric, currency);
    if (value !== null && value > (busiest?.value ?? 0) && !isPartialUsageCalendarMetric(bucket.totals, metric)) {
      busiest = { date: bucket.date, value };
    }
    if ((bucket.totals.peakParallel ?? 0) > (peak?.count ?? 0)) peak = { date: bucket.date, count: bucket.totals.peakParallel! };
    const agents = bucket.agents.filter((entry) => entry.agentId !== null && ((entry.metrics.eventCount ?? 0) > 0 || (entry.metrics.busyMs ?? 0) > 0)).length;
    if (agents > (most?.count ?? 0)) most = { date: bucket.date, count: agents };
  }
  let longest: { agentId: string | null; ms: number } | null = null;
  for (const row of slice.howYouWork?.runLengths?.byAgent ?? []) for (const ms of row.durationsMs) if (ms > (longest?.ms ?? 0)) longest = { agentId: row.agentId, ms };
  return {
    longestStreak: streak && streaks?.longestRange ? { ...streak, ...streaks.longestRange } : null,
    busiestDay: busiest, currency, peakParallel: peak, longestClosedTurn: longest, mostAgents: most, mergedPrs,
  };
}

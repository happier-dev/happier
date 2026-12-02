import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import type { UsageAnalyticsContribution, UsageAnalyticsQueryResponse } from './usageAnalyticsContracts.js';
import { addUsageMeasurements, createEmptyUsageSelectedCost, mergeUsageSelectedCosts, resolveUsageContributionCosts, resolveUsageMeasuredTokens, selectResolvedUsageCost,
    type UsageSelectedCostAccumulator } from './usageAggregation.js';
import { createUsageFixedBucketResolver, resolveUsageBucketBounds, resolveUsageCalendarDateStart, resolveUsageCalendarInstant } from './usageCalendar.js';
import type { UsageCostMode } from './usageCostFacts.js';
import { isUsageNightHour, summarizeUsageConcurrency, UsageNightHoursV1Schema,
    type UsageWorkIntervalSegment, type UsageWorkIntervalsInput, type UsageWorkIntervalsProjection } from './usageWorkIntervals.js';

const Count = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));
const Amount = lazyZodSchema(() => z.number().check(z.nonnegative()));
const Coverage = lazyZodSchema(() => z.enum(['complete_for_supplied_facts', 'partial', 'unknown', 'unavailable']));
const CoverageFields = lazyZodSchema(() => z.strictObject({ accounting: Coverage, busy: Coverage, steering: Coverage }));
const AgentId = lazyZodSchema(() => z.nullable(z.string().check(z.minLength(1))));
const Cost = lazyZodSchema(() => z.strictObject({ amountUsd: Amount, currency: z.string(), source: z.string(), partial: z.optional(z.literal(true)),
    kind: z.enum(['reported', 'estimated', 'api_equivalent', 'invoice', 'mixed']) }));
const Metrics = lazyZodSchema(() => z.strictObject({
    tokens: z.nullable(Count), tokensFromParts: z.optional(z.literal(true)), eventCount: z.nullable(Count), sessions: z.nullable(Count), cost: z.nullable(Cost),
    busyMs: z.nullable(Amount), steeringCount: z.nullable(Count), peakParallel: z.nullable(Count),
}));
const Leader = lazyZodSchema(() => z.strictObject({
    status: z.enum(['unavailable', 'empty', 'leading', 'tied', 'unattributed']), agentIds: z.array(z.string()), includesUnknown: z.boolean(),
}));
const Leaders = lazyZodSchema(() => z.strictObject({ tokens: Leader, eventCount: Leader, sessions: Leader,
    cost: Leader, busyMs: Leader, steeringCount: Leader, peakParallel: Leader }));
const Bounds = { startMs: z.number().check(z.int()), endMs: z.number().check(z.int()) };
const AgentFigures = lazyZodSchema(() => z.strictObject({ agentId: AgentId, metrics: Metrics, coverage: CoverageFields }));
const Figures = lazyZodSchema(() => z.strictObject({
    totals: Metrics, agents: z.array(AgentFigures), leaders: Leaders,
}));
const PeriodSummary = lazyZodSchema(() => z.strictObject({
    ...Figures.shape,
    agents: z.array(z.strictObject({ ...AgentFigures.shape, shares: z.strictObject({
        tokens: z.nullable(z.number().check(z.minimum(0), z.maximum(1))),
        cost: z.nullable(z.number().check(z.minimum(0), z.maximum(1))),
    }) })),
}));
const Bucket = lazyZodSchema(() => z.strictObject({ ...Bounds, date: z.string(),
    weekday: z.number().check(z.int(), z.minimum(0), z.maximum(6)), hour: z.nullable(z.number().check(z.int(), z.minimum(0), z.maximum(23))),
    ...Figures.shape,
}));
const WeekdayHourBucket = lazyZodSchema(() => z.strictObject({
    weekday: z.number().check(z.int(), z.minimum(0), z.maximum(6)), hour: z.number().check(z.int(), z.minimum(0), z.maximum(23)), ...Figures.shape,
}));
const HourOfDayBucket = lazyZodSchema(() => z.strictObject({
    hour: z.number().check(z.int(), z.minimum(0), z.maximum(23)), ...Figures.shape,
}));

/** Private Usage projection. Public preparation selects only its separately consented leaves. */
export const UsageAgentCalendarSchema = lazyZodSchema(() => z.strictObject({
    period: z.strictObject(Bounds), timeZoneOffsetMinutes: z.number().check(z.int(), z.minimum(-840), z.maximum(840)),
    costMode: z.enum(['auto', 'reported', 'estimated', 'api_equivalent']), coverage: CoverageFields,
    periodSummary: PeriodSummary,
    // Days/weeks include empty covered buckets. Hour projections are fact-populated:
    // callers use the measure's coverage to distinguish absent empty cells from missing evidence.
    days: z.array(Bucket), weeks: z.array(Bucket), hours: z.array(Bucket),
    weekdayHourBuckets: z.array(WeekdayHourBucket),
    hourOfDayBuckets: z.array(HourOfDayBucket),
    agentActiveDays: z.array(z.strictObject({ agentId: AgentId, days: Count, coverage: Coverage })),
    weeklyAgentMix: z.array(z.strictObject({ ...Bounds, mix: z.array(z.strictObject({ agentId: AgentId,
        share: z.number().check(z.minimum(0), z.maximum(1)), coverage: Coverage })) })),
    weeklyPeakParallel: z.array(z.strictObject({ ...Bounds, peak: Count, coverage: Coverage })),
    dayNightActivity: z.nullable(z.strictObject({ basis: z.literal('recorded_activity'), window: UsageNightHoursV1Schema,
        dayShare: z.number().check(z.minimum(0), z.maximum(1)), nightShare: z.number().check(z.minimum(0), z.maximum(1)), coverage: Coverage })),
    machineKinds: z.strictObject({ status: z.literal('unavailable'), reason: z.literal('no_witnessed_kind') }),
}));
export type UsageAgentCalendar = z.infer<typeof UsageAgentCalendarSchema>;

/** The summary owner admits an unchanged population within the same terminal local hour. */
export function rebaseUsageAgentAccountingCalendarEnd(value: UsageAgentCalendar, endMs: number): UsageAgentCalendar {
    const extendTerminal = <T extends { endMs: number }>(cells: T[]): T[] => {
        const last = cells.at(-1);
        return last?.endMs === value.period.endMs ? [...cells.slice(0, -1), { ...last, endMs }] : cells;
    };
    return { ...value, period: { ...value.period, endMs },
        days: extendTerminal(value.days), weeks: extendTerminal(value.weeks), hours: extendTerminal(value.hours),
        weeklyAgentMix: extendTerminal(value.weeklyAgentMix), weeklyPeakParallel: extendTerminal(value.weeklyPeakParallel) };
}

type CalendarBucket = UsageAgentCalendar['days'][number];
type CalendarMetrics = CalendarBucket['totals'];
type CalendarCoverage = z.infer<typeof Coverage>;
type CalendarSteeringHour = Readonly<{ agentId: string | null; date: string; weekday: number; hour: number; steeringCount: number | null }>;
export interface UsageAgentCalendarInput {
    period: UsageWorkIntervalsInput['period'];
    timeZoneOffsetMinutes: number;
    accounting?: UsageAnalyticsQueryResponse;
    /** Selected money admitted once for these ordered rows; calendar still owns every partition and merge. */
    accountingSelectedCosts?: (rows: readonly UsageAnalyticsContribution[], mode: UsageCostMode) => readonly UsageSelectedCostAccumulator[];
    /** Canonical accounting operands retained without historical contribution bodies. */
    accountingHourFacts?: readonly UsageAgentAccountingHourFacts[];
    intervals?: UsageWorkIntervalsProjection | null;
    detailStatus?: 'available' | 'partial' | 'unknown';
    costMode?: UsageCostMode;
    nightHours?: UsageWorkIntervalsInput['nightHours'];
    /** Canonical Human-loop projection; this owner never reinterprets or deduplicates accepted inputs. */
    steering?: Readonly<{ inputsObserved: boolean; coverage: 'complete_for_supplied_facts' | 'partial'; hourly: readonly CalendarSteeringHour[] }> | null;
    /** Explicit derived value carried by the admitted read/batch, never a separate cache. */
    accountingCalendar?: UsageAgentAccountingCalendar;
}

export interface UsageAgentAccountingCalendar {
    accounting: UsageAnalyticsQueryResponse | undefined;
    period: UsageWorkIntervalsInput['period'];
    timeZoneOffsetMinutes: number;
    costMode: UsageCostMode;
    projection: UsageAgentCalendar;
}

export interface UsageCalendarAccountingFacts {
    contributionCount: number;
    tokens: number | null;
    tokensFromParts?: true;
    eventCount: number | null;
    sessionIds: string[] | null;
    sources: Array<{ source: UsageAnalyticsContribution['source']; path: string; machineId: string | null }>;
}
export interface UsageAgentAccountingHourFacts {
    startMs: number;
    agents: Array<{ agentId: string | null; facts: UsageCalendarAccountingFacts }>;
}

/** The same distinct membership and measurement-presence reducer serves rows and retained cells. */
export function mergeUsageCalendarAccountingFacts(parts: readonly UsageCalendarAccountingFacts[]): UsageCalendarAccountingFacts {
    const sessionIds = new Set<string>();
    const sources = new Map<string, UsageCalendarAccountingFacts['sources'][number]>();
    let contributionCount = 0;
    let tokens: number | null = null;
    let tokensFromParts = false;
    let eventCount: number | null = 0;
    let knownSessions = true;
    for (const part of parts) {
        contributionCount += part.contributionCount;
        if (part.contributionCount > 0) {
            tokens = addUsageMeasurements(tokens, part.tokens);
            tokensFromParts ||= part.tokensFromParts === true;
        }
        eventCount = eventCount === null || part.eventCount === null ? null : eventCount + part.eventCount;
        if (part.sessionIds === null) knownSessions = false;
        else for (const id of part.sessionIds) sessionIds.add(id);
        for (const source of part.sources) sources.set(JSON.stringify([source.source, source.path, source.machineId]), source);
    }
    return { contributionCount, tokens: contributionCount === 0 ? 0 : tokens, ...(tokensFromParts ? { tokensFromParts: true } : {}),
        eventCount, sessionIds: knownSessions ? [...sessionIds] : null, sources: [...sources.values()] };
}

function admitCalendarAccountingOperand(row: UsageAnalyticsContribution) {
    const source = { source: row.source, path: row.sourceContext?.path ?? 'unknown', machineId: row.machineId };
    return { agentId: row.agentId, sessionId: row.sessionId, eventCount: row.eventCount,
        measured: resolveUsageMeasuredTokens(row.tokens), source,
        sourceKey: JSON.stringify([source.source, source.path, source.machineId]) };
}

type UsageCalendarAccountingOperand = ReturnType<typeof admitCalendarAccountingOperand>;

function reduceCalendarAccountingOperands<Row>(rows: readonly Row[],
    operandOf: (row: Row) => UsageCalendarAccountingOperand): UsageCalendarAccountingFacts {
    const sessionIds = new Set<string>();
    const sources = new Map<string, UsageCalendarAccountingFacts['sources'][number]>();
    let tokens: number | null = null;
    let tokensFromParts = false;
    let eventCount: number | null = 0;
    let knownSessions = true;
    for (const row of rows) {
        const { measured, eventCount: count, sessionId, source, sourceKey } = operandOf(row);
        tokens = addUsageMeasurements(tokens, measured.total);
        tokensFromParts ||= measured.fromParts;
        eventCount = eventCount === null || count === undefined ? null : eventCount + count;
        if (measured.total !== 0 || count !== 0) {
            if (sessionId === null) knownSessions = false;
            else sessionIds.add(sessionId);
        }
        sources.set(sourceKey, source);
    }
    return { contributionCount: rows.length, tokens: rows.length === 0 ? 0 : tokens, ...(tokensFromParts ? { tokensFromParts: true } : {}),
        eventCount, sessionIds: knownSessions ? [...sessionIds] : null, sources: [...sources.values()] };
}

export function projectUsageCalendarAccountingFacts(rows: readonly UsageAnalyticsContribution[]): UsageCalendarAccountingFacts {
    return reduceCalendarAccountingOperands(rows, admitCalendarAccountingOperand);
}

function reduceAdmittedCalendarAccounting(rows: readonly UsageCalendarAccountingOperand[]): UsageCalendarAccountingFacts {
    return reduceCalendarAccountingOperands(rows, row => row);
}

function groupCalendarAccountingRowsByAgent(rows: readonly UsageCalendarAccountingOperand[]) {
    const groups = new Map<string | null, UsageCalendarAccountingOperand[]>();
    for (const row of rows) {
        const group = groups.get(row.agentId);
        if (group) group.push(row);
        else groups.set(row.agentId, [row]);
    }
    return groups;
}

/** Open accounting calendars begin on the selected population's first observed local day. */
export function resolveUsageAccountingCalendarPeriod(input: {
    period: Readonly<{ startMs?: number; endMs: number }>;
    accounting?: UsageAnalyticsQueryResponse;
    timeZoneOffsetMinutes: number;
    observationStartMs?: number;
    intervals?: UsageWorkIntervalsProjection | null;
    steering?: UsageAgentCalendarInput['steering'];
}): UsageWorkIntervalsInput['period'] {
    const { endMs } = input.period;
    if (input.period.startMs !== undefined) return { startMs: input.period.startMs, endMs };
    const carried = input.accounting?.summary?.accountingCalendar?.value;
    let firstObserved = input.observationStartMs ?? input.accounting?.summary?.observationRange?.startMs;
    if (firstObserved === undefined && carried?.period.endMs === endMs && carried.timeZoneOffsetMinutes === input.timeZoneOffsetMinutes
        && carried.period.startMs < endMs) firstObserved = carried.period.startMs;
    if (firstObserved === undefined) for (const row of input.accounting?.contributions ?? []) {
        const observedAtMs = row.observedAtMs;
        firstObserved = firstObserved === undefined ? observedAtMs : Math.min(firstObserved, observedAtMs);
    }
    for (const lane of input.intervals?.lanes ?? []) for (const span of lane.busy) {
        firstObserved = firstObserved === undefined ? span.startMs : Math.min(firstObserved, span.startMs);
    }
    for (const row of input.steering?.hourly ?? []) {
        const instant = resolveUsageCalendarDateStart(row.date, input.timeZoneOffsetMinutes) + row.hour * 3_600_000;
        firstObserved = firstObserved === undefined ? instant : Math.min(firstObserved, instant);
    }
    return { startMs: firstObserved === undefined ? endMs
        : resolveUsageBucketBounds('day', firstObserved, input.timeZoneOffsetMinutes).bucketStartMs, endMs };
}

export function projectUsageAgentAccountingCalendar(input: Pick<UsageAgentCalendarInput,
    'accounting' | 'period' | 'timeZoneOffsetMinutes' | 'costMode' | 'accountingSelectedCosts' | 'accountingHourFacts'>): UsageAgentAccountingCalendar {
    const carried = input.accounting?.contributions === undefined ? input.accounting?.summary?.accountingCalendar?.value : undefined;
    const projection = carried?.period.startMs === input.period.startMs && carried.period.endMs === input.period.endMs
        && carried.timeZoneOffsetMinutes === input.timeZoneOffsetMinutes && carried.costMode === (input.costMode ?? 'auto') ? carried : undefined;
    return { accounting: input.accounting, period: { ...input.period }, timeZoneOffsetMinutes: input.timeZoneOffsetMinutes,
        costMode: input.costMode ?? 'auto', projection: projection ?? projectUsageAgentCalendarPopulation({ accounting: input.accounting,
            period: input.period, timeZoneOffsetMinutes: input.timeZoneOffsetMinutes, costMode: input.costMode,
            accountingSelectedCosts: input.accountingSelectedCosts, accountingHourFacts: input.accountingHourFacts }) };
}

type BusyFigures = { busyMs: number; peakParallel: number };
type BucketPopulation = { rows: UsageCalendarAccountingOperand[];
    accounting: Map<string | null, UsageCalendarAccountingFacts[]>;
    busy: Map<string | null, BusyFigures>; busyTotal: BusyFigures; steering: Map<string | null, Array<number | null>>;
    costs: Map<string | null, UsageSelectedCostAccumulator> };
type BucketFacts = BucketPopulation & { startMs: number; endMs: number };
const compareAgent = (left: string | null, right: string | null) => (left ?? '').localeCompare(right ?? '');

/** Absent or zero measurements do not establish a measured share. */
export function resolveUsageCalendarShare(value: number | null, total: number | null): number | null {
    return value !== null && total !== null && value > 0 && total > 0 ? value / total : null;
}

function createBucketPopulation(): BucketPopulation {
    return { rows: [], accounting: new Map(), busy: new Map(), busyTotal: { busyMs: 0, peakParallel: 0 }, steering: new Map(), costs: new Map() };
}

/** Dated hour populations are disjoint: durations add and concurrency peaks take their maximum. */
function appendBusyFigures(target: BusyFigures, source: BusyFigures): void {
    target.busyMs += source.busyMs;
    target.peakParallel = Math.max(target.peakParallel, source.peakParallel);
}

function appendBucketPopulation(target: BucketPopulation, source: BucketPopulation, costMode: UsageCostMode): void {
    for (const row of source.rows) target.rows.push(row);
    for (const [agentId, facts] of source.accounting) target.accounting.set(agentId, [...target.accounting.get(agentId) ?? [], ...facts]);
    for (const [agentId, figures] of source.busy) {
        const combined = target.busy.get(agentId) ?? { busyMs: 0, peakParallel: 0 };
        appendBusyFigures(combined, figures);
        target.busy.set(agentId, combined);
    }
    appendBusyFigures(target.busyTotal, source.busyTotal);
    for (const [agentId, values] of source.steering) {
        const combined = target.steering.get(agentId) ?? [];
        for (const value of values) combined.push(value);
        target.steering.set(agentId, combined);
    }
    for (const [agentId, cost] of source.costs) target.costs.set(agentId,
        mergeUsageSelectedCosts(target.costs.get(agentId) ?? createEmptyUsageSelectedCost(), cost, costMode));
}

type CoverageSource = NonNullable<UsageAnalyticsQueryResponse['coverage']>['sources'][number];

/** Each contribution's source member, resolved once: coverage is asked per Agent in every bucket of every granularity. */
function createCoverageSourceLookup(accounting: UsageAnalyticsQueryResponse | undefined): (row: UsageCalendarAccountingFacts['sources'][number]) => CoverageSource | undefined {
    // source → path → machine (null for none); nested maps avoid building a key string for every row of every projection.
    const index = new Map<string | null, Map<string, Map<string | null, CoverageSource>>>();
    for (const source of accounting?.coverage?.sources ?? []) {
        const byPath = index.get(source.source) ?? new Map<string, Map<string | null, CoverageSource>>();
        index.set(source.source, byPath);
        const byMachine = byPath.get(source.path) ?? new Map<string | null, CoverageSource>();
        byPath.set(source.path, byMachine);
        // The first matching entry wins, as the previous linear search did.
        const machineId = source.machineId ?? null;
        if (!byMachine.has(machineId)) byMachine.set(machineId, source);
    }
    return row => index.get(row.source)?.get(row.path)?.get(row.machineId);
}

/** Completeness belongs to the actual source members, never a global badge copied to each Agent. */
function accountingCoverage(facts: UsageCalendarAccountingFacts | undefined, accounting: UsageAnalyticsQueryResponse | undefined,
    sourceOf: (row: UsageCalendarAccountingFacts['sources'][number]) => CoverageSource | undefined): CalendarCoverage {
    if (facts === undefined) return 'unavailable';
    if (facts.contributionCount === 0) return accounting?.coverage?.status === 'complete' && accounting.coverage.range.complete
        ? 'complete_for_supplied_facts' : 'unknown';
    const coverage = accounting?.coverage;
    const sources = facts.sources.map(sourceOf);
    if (sources.some(source => source === undefined || source.status === 'unknown' || source.status === 'unsupported')) return 'unknown';
    return coverage?.range.complete && sources.every(source => source?.status === 'available' && source.historyComplete === true)
        ? 'complete_for_supplied_facts' : 'partial';
}

export function resolveUsageCalendarLeaders(agents: CalendarBucket['agents'], metric: keyof z.infer<typeof Leaders>, total: CalendarMetrics): z.infer<typeof Leader> {
    const amount = (metrics: CalendarMetrics) => metric === 'cost' ? metrics.cost?.amountUsd ?? null : metrics[metric];
    const totalValue = amount(total);
    if (totalValue === null || agents.some(agent => amount(agent.metrics) === null)) return { status: 'unavailable', agentIds: [], includesUnknown: false };
    if (totalValue === 0) return { status: 'empty', agentIds: [], includesUnknown: false };
    const maximum = agents.reduce((maximum, agent) => Math.max(maximum, amount(agent.metrics) ?? 0), 0);
    const winners = agents.filter(agent => amount(agent.metrics) === maximum);
    const agentIds = winners.flatMap(agent => agent.agentId === null ? [] : [agent.agentId]);
    const includesUnknown = winners.some(agent => agent.agentId === null);
    return { status: winners.length > 1 ? 'tied' : includesUnknown ? 'unattributed' : 'leading', agentIds, includesUnknown };
}

function projectDayNightActivity(input: Pick<UsageAgentCalendarInput, 'accounting' | 'nightHours'>): UsageAgentCalendar['dayNightActivity'] {
    const activityBuckets = input.accounting?.activity?.weekdayHourBuckets;
    const activityTotal = activityBuckets?.reduce((sum, row) => sum + row.eventCount, 0) ?? 0;
    if (!input.nightHours || !activityBuckets || activityTotal === 0) return null;
    const nightCount = activityBuckets.reduce((sum, row) => sum + (isUsageNightHour(row.hour, input.nightHours!) ? row.eventCount : 0), 0);
    return { basis: 'recorded_activity', window: input.nightHours, dayShare: (activityTotal - nightCount) / activityTotal,
        nightShare: nightCount / activityTotal,
        coverage: input.accounting?.coverage?.status === 'complete' && input.accounting.coverage.range.complete ? 'complete_for_supplied_facts' : 'partial' };
}

export function isUsageCalendarActiveAgentDay(metrics: Pick<CalendarMetrics, 'tokens' | 'eventCount' | 'busyMs'>): boolean {
    return (metrics.tokens ?? 0) > 0 || (metrics.eventCount ?? 0) > 0 || (metrics.busyMs ?? 0) > 0;
}

/** Counts the date union of the same Agent activity used for the per-Agent day totals. */
export function countUsageCalendarActiveDays(days: UsageAgentCalendar['days']): number {
    return days.filter(day => day.agents.some(agent => isUsageCalendarActiveAgentDay(agent.metrics))).length;
}

function projectActiveDays(days: UsageAgentCalendar['days'], accounting: ReadonlyMap<string | null, CalendarCoverage>,
    busyAgents: ReadonlySet<string | null>, busyCoverage: CalendarCoverage): UsageAgentCalendar['agentActiveDays'] {
    const membership = new Map<string | null, Set<string>>();
    for (const day of days) for (const agent of day.agents) {
        if (!isUsageCalendarActiveAgentDay(agent.metrics)) continue;
        const active = membership.get(agent.agentId) ?? new Set<string>();
        active.add(day.date);
        membership.set(agent.agentId, active);
    }
    return [...membership.entries()].sort(([left], [right]) => compareAgent(left, right)).map(([agentId, active]) => {
        const observedBusy = busyAgents.has(agentId);
        let coverage = accounting.get(agentId) ?? (observedBusy ? busyCoverage : 'unavailable');
        if (observedBusy && busyCoverage !== 'complete_for_supplied_facts' && coverage === 'complete_for_supplied_facts') coverage = 'partial';
        return { agentId, days: active.size, coverage };
    });
}

function projectWeeklyAgentMix(weeks: UsageAgentCalendar['weeks']): UsageAgentCalendar['weeklyAgentMix'] {
    return weeks.filter(week => week.totals.tokens !== null).map(week => ({ startMs: week.startMs, endMs: week.endMs,
        mix: week.totals.tokens! > 0 ? week.agents.filter(agent => (agent.metrics.tokens ?? 0) > 0).map(agent => ({ agentId: agent.agentId,
            share: agent.metrics.tokens! / week.totals.tokens!, coverage: agent.coverage.accounting })) : [] }));
}

/** Compose private evidence onto a read-owned accounting reduction without folding its rows again. */
export function projectUsageAgentCalendar(input: UsageAgentCalendarInput): UsageAgentCalendar {
    const carried = input.accountingCalendar ?? (input.accounting?.contributions === undefined && input.accounting?.summary?.accountingCalendar
        ? projectUsageAgentAccountingCalendar(input) : undefined);
    if (!carried || carried.accounting !== input.accounting || carried.period.startMs < input.period.startMs
        || carried.period.endMs !== input.period.endMs || carried.timeZoneOffsetMinutes !== input.timeZoneOffsetMinutes
        || carried.costMode !== (input.costMode ?? 'auto')) return projectUsageAgentCalendarPopulation(input);
    const accounting = carried.projection;
    if ((!input.intervals && !input.steering || input.detailStatus === 'unknown') && carried.period.startMs === input.period.startMs) return input.nightHours
        ? { ...accounting, dayNightActivity: projectDayNightActivity(input) } : accounting;
    const detail = projectUsageAgentCalendarPopulation({ ...input, accounting: undefined, accountingCalendar: undefined });
    const defaultAccounting = (): CalendarMetrics => ({ tokens: accounting.coverage.accounting === 'complete_for_supplied_facts' ? 0 : null,
        eventCount: accounting.coverage.accounting === 'complete_for_supplied_facts' ? 0 : null,
        sessions: accounting.coverage.accounting === 'complete_for_supplied_facts' ? 0 : null, cost: null,
        busyMs: null, peakParallel: null, steeringCount: null });
    const defaultPrivate = (): CalendarMetrics => ({ tokens: null, eventCount: null, sessions: null, cost: null,
        busyMs: detail.coverage.busy === 'complete_for_supplied_facts' ? 0 : null,
        peakParallel: detail.coverage.busy === 'complete_for_supplied_facts' ? 0 : null,
        steeringCount: detail.coverage.steering === 'complete_for_supplied_facts' ? 0 : null });
    const combineMetrics = (a: CalendarMetrics, b: CalendarMetrics): CalendarMetrics => ({
        tokens: a.tokens, eventCount: a.eventCount, sessions: a.sessions, cost: a.cost,
        ...(a.tokensFromParts ? { tokensFromParts: true } : {}),
        busyMs: b.busyMs, peakParallel: b.peakParallel, steeringCount: b.steeringCount,
    });
    const combineFigures = (a: z.infer<typeof Figures> | undefined, b: z.infer<typeof Figures> | undefined): z.infer<typeof Figures> => {
        const accountingAgents = new Map(a?.agents.map(agent => [agent.agentId, agent]));
        const privateAgents = new Map(b?.agents.map(agent => [agent.agentId, agent]));
        const agents = [...new Set([...accountingAgents.keys(), ...privateAgents.keys()])].sort(compareAgent).map(agentId => {
            const aa = accountingAgents.get(agentId);
            const bb = privateAgents.get(agentId);
            return { agentId, metrics: combineMetrics(aa?.metrics ?? defaultAccounting(), bb?.metrics ?? defaultPrivate()),
                coverage: { accounting: aa?.coverage.accounting ?? (input.accounting?.contributions === undefined && !input.accounting?.summary ? 'unavailable' as const : 'unknown' as const),
                    busy: detail.coverage.busy, steering: detail.coverage.steering } };
        });
        const totals = combineMetrics(a?.totals ?? defaultAccounting(), b?.totals ?? defaultPrivate());
        return { totals, agents, leaders: { tokens: resolveUsageCalendarLeaders(agents, 'tokens', totals), eventCount: resolveUsageCalendarLeaders(agents, 'eventCount', totals),
            sessions: resolveUsageCalendarLeaders(agents, 'sessions', totals), cost: resolveUsageCalendarLeaders(agents, 'cost', totals), busyMs: resolveUsageCalendarLeaders(agents, 'busyMs', totals),
            steeringCount: resolveUsageCalendarLeaders(agents, 'steeringCount', totals), peakParallel: resolveUsageCalendarLeaders(agents, 'peakParallel', totals) } };
    };
    const combineGroups = <T extends z.infer<typeof Figures>>(a: readonly T[], b: readonly T[], key: (row: T) => string): T[] => {
        const groups = new Map<string, { accounting?: T; detail?: T }>();
        for (const row of a) groups.set(key(row), { accounting: row });
        for (const row of b) { const group = groups.get(key(row)) ?? {}; group.detail = row; groups.set(key(row), group); }
        return [...groups.values()].map(group => ({ ...(group.accounting ?? group.detail!), ...combineFigures(group.accounting, group.detail) }));
    };
    const days = combineGroups(accounting.days, detail.days, row => row.date).sort((a, b) => a.startMs - b.startMs);
    const accountingWeeks = accounting.weeks.map(week => {
        const startMs = Math.max(input.period.startMs, resolveUsageBucketBounds('week', week.startMs, input.timeZoneOffsetMinutes).bucketStartMs);
        if (startMs === week.startMs) return week;
        const { date, weekday } = resolveUsageCalendarInstant(startMs, input.timeZoneOffsetMinutes);
        return { ...week, startMs, date, weekday };
    });
    const weeks = combineGroups(accountingWeeks, detail.weeks, row => String(row.startMs)).sort((a, b) => a.startMs - b.startMs);
    const hours = combineGroups(accounting.hours, detail.hours, row => String(row.startMs)).sort((a, b) => a.startMs - b.startMs);
    const weekdayHourBuckets = combineGroups(accounting.weekdayHourBuckets, detail.weekdayHourBuckets, row => `${row.weekday}:${row.hour}`)
        .sort((a, b) => a.weekday - b.weekday || a.hour - b.hour);
    const hourOfDayBuckets = combineGroups(accounting.hourOfDayBuckets, detail.hourOfDayBuckets, row => String(row.hour)).sort((a, b) => a.hour - b.hour);
    const figures = combineFigures(accounting.periodSummary, detail.periodSummary);
    const accountingAgents = new Map(accounting.periodSummary.agents.map(agent => [agent.agentId, agent]));
    const periodSummary: UsageAgentCalendar['periodSummary'] = { ...figures, agents: figures.agents.map(agent => ({ ...agent,
        shares: accountingAgents.get(agent.agentId)?.shares ?? { tokens: null, cost: null } })) };
    const agentActiveDays = projectActiveDays(days, new Map(accounting.periodSummary.agents.map(agent => [agent.agentId, agent.coverage.accounting])),
        new Set(detail.periodSummary.agents.filter(agent => (agent.metrics.busyMs ?? 0) > 0).map(agent => agent.agentId)), detail.coverage.busy);
    return { ...accounting, period: input.period, coverage: { accounting: accounting.coverage.accounting, busy: detail.coverage.busy, steering: detail.coverage.steering },
        days, weeks, hours, weekdayHourBuckets, hourOfDayBuckets, periodSummary, agentActiveDays,
        weeklyAgentMix: projectWeeklyAgentMix(weeks), weeklyPeakParallel: detail.weeklyPeakParallel, dayNightActivity: projectDayNightActivity(input) };
}

/** Complete reconciled accounting and already-clipped witnessed lanes are the only populations. */
function projectUsageAgentCalendarPopulation(input: UsageAgentCalendarInput): UsageAgentCalendar {
    const { period, timeZoneOffsetMinutes } = input;
    if (!Number.isSafeInteger(period.startMs) || !Number.isSafeInteger(period.endMs) || period.endMs < period.startMs
        || !Number.isInteger(timeZoneOffsetMinutes) || Math.abs(timeZoneOffsetMinutes) > 840) throw new RangeError('Invalid usage calendar period or offset');
    const costMode = input.costMode ?? 'auto';
    const suppliedRows = input.accounting?.contributions;
    const rows = suppliedRows?.filter(row => row.observedAtMs >= period.startMs && row.observedAtMs < period.endMs);
    // Resolve overlap against the whole selected query before partitioning; the report's
    // covered earlier estimates cannot become another charge in an earlier calendar bucket.
    const selectedCosts = rows === undefined ? [] : input.accountingSelectedCosts
        ? input.accountingSelectedCosts(rows, costMode)
        : resolveUsageContributionCosts(rows, costMode).map(cost => selectResolvedUsageCost(cost, costMode));
    // Wider calendars re-use admitted measurements and coverage keys in their
    // witnessed row order. Regrouping decimal addition changes public Numbers.
    const accountingOperands = rows?.map(admitCalendarAccountingOperand);
    const hasAccountingInput = rows !== undefined || input.accountingHourFacts !== undefined;
    const intervals = input.detailStatus !== 'unknown' && input.intervals && input.intervals.period.startMs <= period.startMs
        && input.intervals.period.endMs === period.endMs && input.intervals.timeZoneOffsetMinutes === timeZoneOffsetMinutes ? input.intervals : null;
    const busyCoverage: CalendarCoverage = intervals === null ? 'unavailable'
        : input.detailStatus === 'partial' || intervals.coverage === 'partial' ? 'partial' : 'complete_for_supplied_facts';
    const steering = input.detailStatus === 'unknown' ? null : input.steering;
    const steeringCoverage: CalendarCoverage = steering?.inputsObserved ? steering.coverage : 'unavailable';
    const sourceIndex = createCoverageSourceLookup(input.accounting);
    const allAccounting = input.accountingHourFacts
        ? mergeUsageCalendarAccountingFacts(input.accountingHourFacts.flatMap(hour => hour.agents.map(agent => agent.facts)))
        : accountingOperands && reduceAdmittedCalendarAccounting(accountingOperands);
    // Nonnegative safe integers can be regrouped exactly when their whole
    // sum is safe. Keep witnessed row order for fractional or legacy operands.
    const regroupHours = !input.accountingHourFacts && !!accountingOperands
        && Number.isSafeInteger(allAccounting?.tokens ?? 0)
        && Number.isSafeInteger(allAccounting?.eventCount ?? 0)
        && accountingOperands.every(({ measured, eventCount }) =>
            (measured.total === null || (measured.total >= 0 && Number.isSafeInteger(measured.total)))
            && eventCount !== undefined && eventCount >= 0 && Number.isSafeInteger(eventCount));
    const coverage: UsageAgentCalendar['coverage'] = { accounting: accountingCoverage(allAccounting, input.accounting, sourceIndex), busy: busyCoverage, steering: steeringCoverage };

    const metrics = (facts: UsageCalendarAccountingFacts, busy: BusyFigures | undefined, steers: readonly (number | null)[],
        cost: UsageSelectedCostAccumulator): CalendarMetrics => {
        const hasAccounting = hasAccountingInput && (facts.contributionCount > 0 || coverage.accounting === 'complete_for_supplied_facts');
        const hasBusy = intervals !== null && ((busy?.busyMs ?? 0) > 0 || busyCoverage === 'complete_for_supplied_facts');
        const hasSteers = steering?.inputsObserved === true && (steers.length > 0 || steeringCoverage === 'complete_for_supplied_facts');
        return { tokens: hasAccounting ? facts.tokens : null,
            ...(hasAccounting && facts.tokensFromParts ? { tokensFromParts: true } : {}),
            eventCount: hasAccounting ? facts.eventCount : null,
            sessions: hasAccounting && facts.sessionIds !== null ? facts.sessionIds.length : null,
            cost: cost.available ? cost.selected : null,
            busyMs: hasBusy ? busy?.busyMs ?? 0 : null,
            steeringCount: hasSteers && steers.every(value => value !== null) ? steers.reduce<number>((sum, value) => sum + value!, 0) : null,
            peakParallel: hasBusy ? busy?.peakParallel ?? 0 : null };
    };
    const projectFigures = (population: BucketPopulation): z.infer<typeof Figures> => {
        const rowsByAgent = groupCalendarAccountingRowsByAgent(population.rows);
        const accountingByAgent = new Map([...new Set([...rowsByAgent.keys(), ...population.accounting.keys()])].map(agentId =>
            [agentId, mergeUsageCalendarAccountingFacts([reduceAdmittedCalendarAccounting(rowsByAgent.get(agentId) ?? []),
                ...population.accounting.get(agentId) ?? []])]));
        const members = [...new Set([...accountingByAgent.keys(), ...population.busy.keys(), ...population.steering.keys()])].sort(compareAgent);
        const agents = members.map(agentId => {
            const facts = accountingByAgent.get(agentId) ?? mergeUsageCalendarAccountingFacts([]);
            return { agentId, metrics: metrics(facts, population.busy.get(agentId), population.steering.get(agentId) ?? [],
                population.costs.get(agentId) ?? createEmptyUsageSelectedCost()),
                coverage: { accounting: facts.contributionCount > 0 ? accountingCoverage(facts, input.accounting, sourceIndex) : !hasAccountingInput ? 'unavailable' as const : 'unknown' as const,
                    busy: busyCoverage, steering: steeringCoverage } };
        });
        const totalCost = [...population.costs.values()].reduce((total, cost) => mergeUsageSelectedCosts(total, cost, costMode), createEmptyUsageSelectedCost());
        const totals = metrics(mergeUsageCalendarAccountingFacts([...accountingByAgent.values()]), population.busyTotal, [...population.steering.values()].flat(), totalCost);
        return { totals, agents,
            leaders: { tokens: resolveUsageCalendarLeaders(agents, 'tokens', totals), eventCount: resolveUsageCalendarLeaders(agents, 'eventCount', totals),
                sessions: resolveUsageCalendarLeaders(agents, 'sessions', totals), cost: resolveUsageCalendarLeaders(agents, 'cost', totals), busyMs: resolveUsageCalendarLeaders(agents, 'busyMs', totals),
                steeringCount: resolveUsageCalendarLeaders(agents, 'steeringCount', totals), peakParallel: resolveUsageCalendarLeaders(agents, 'peakParallel', totals) } };
    };
    const projectBuckets = (granularity: 'day' | 'week' | 'hour', hours?: readonly BucketFacts[]): { facts: BucketFacts[]; buckets: CalendarBucket[] } => {
        const buckets = new Map<number, BucketFacts>();
        const boundsAt = createUsageFixedBucketResolver(granularity, period.startMs, timeZoneOffsetMinutes);
        for (let cursor = period.startMs; granularity !== 'hour' && cursor < period.endMs;) {
            const bounds = boundsAt(cursor);
            const endMs = Math.min(period.endMs, bounds.bucketEndMs);
            buckets.set(bounds.bucketStartMs, { startMs: cursor, endMs, ...createBucketPopulation() });
            cursor = endMs;
        }
        const bucketAt = (instant: number) => {
            const bounds = boundsAt(instant);
            let bucket = buckets.get(bounds.bucketStartMs);
            if (!bucket && granularity === 'hour' && instant >= period.startMs && instant < period.endMs) {
                bucket = { startMs: Math.max(period.startMs, bounds.bucketStartMs), endMs: Math.min(period.endMs, bounds.bucketEndMs),
                    ...createBucketPopulation() };
                buckets.set(bounds.bucketStartMs, bucket);
            }
            return bucket;
        };
        if (hours) for (const hour of hours) appendBucketPopulation(bucketAt(hour.startMs)!, hour, costMode);
        else {
        const busySpans = new Map<BucketFacts, Map<string | null, UsageWorkIntervalSegment[]>>();
        for (const hour of input.accountingHourFacts ?? []) {
            const bucket = bucketAt(Math.max(hour.startMs, period.startMs));
            if (!bucket) continue;
            for (const agent of hour.agents) bucket.accounting.set(agent.agentId, [...bucket.accounting.get(agent.agentId) ?? [], agent.facts]);
        }
        for (const [index, row] of (rows ?? []).entries()) {
            const bucket = bucketAt(row.observedAtMs)!;
            bucket.rows.push(accountingOperands![index]!);
            bucket.costs.set(row.agentId, mergeUsageSelectedCosts(bucket.costs.get(row.agentId) ?? createEmptyUsageSelectedCost(),
                selectedCosts[index]!, costMode));
        }
        for (const lane of intervals?.lanes ?? []) for (const span of lane.busy) {
            for (let cursor = Math.max(span.startMs, period.startMs); cursor < Math.min(span.endMs, period.endMs);) {
                const bucket = bucketAt(cursor)!;
                const endMs = Math.min(bucket.endMs, span.endMs);
                const agents = busySpans.get(bucket) ?? new Map<string | null, UsageWorkIntervalSegment[]>();
                const spans = agents.get(lane.agentId) ?? [];
                spans.push({ startMs: cursor, endMs });
                agents.set(lane.agentId, spans);
                busySpans.set(bucket, agents);
                cursor = endMs;
            }
        }
        // Clip and sweep only the canonical hour population. Every later calendar
        // partition consumes these figures, never copies or re-sweeps its raw spans.
        for (const [bucket, agents] of busySpans) {
            const allSpans: UsageWorkIntervalSegment[] = [];
            for (const [agentId, spans] of agents) {
                const busyMs = spans.reduce((sum, span) => sum + span.endMs - span.startMs, 0);
                bucket.busy.set(agentId, { busyMs, peakParallel: summarizeUsageConcurrency(spans).maxParallel });
                bucket.busyTotal.busyMs += busyMs;
                for (const span of spans) allSpans.push(span);
            }
            bucket.busyTotal.peakParallel = summarizeUsageConcurrency(allSpans).maxParallel;
        }
        for (const row of steering?.hourly ?? []) {
            const instant = resolveUsageCalendarDateStart(row.date, timeZoneOffsetMinutes) + row.hour * 3_600_000;
            // The canonical steering reducer already selects exact instants; a partial
            // leading hour remains part of the same admitted local calendar cell.
            const bucket = bucketAt(Math.max(instant, period.startMs));
            if (!bucket || instant + 3_600_000 <= period.startMs || instant >= period.endMs) continue;
            const values = bucket.steering.get(row.agentId) ?? [];
            values.push(row.steeringCount);
            bucket.steering.set(row.agentId, values);
        }
        }
        const facts = [...buckets.values()].sort((left, right) => left.startMs - right.startMs);
        if (granularity === 'hour' && regroupHours) for (const bucket of facts) {
            for (const [agentId, group] of groupCalendarAccountingRowsByAgent(bucket.rows)) {
                bucket.accounting.set(agentId, [reduceAdmittedCalendarAccounting(group)]);
            }
            bucket.rows = [];
        }
        return { facts, buckets: facts.map(bucket => {
            const calendar = resolveUsageCalendarInstant(bucket.startMs, timeZoneOffsetMinutes);
            return { startMs: bucket.startMs, endMs: bucket.endMs, date: calendar.date, weekday: calendar.weekday,
                hour: granularity === 'hour' ? calendar.hour : null, ...projectFigures(bucket) };
        }) };
    };
    const hourProjection = projectBuckets('hour');
    const days = projectBuckets('day', hourProjection.facts).buckets;
    const weeks = projectBuckets('week', hourProjection.facts).buckets;
    const hours = hourProjection.buckets;
    const periodPopulation = createBucketPopulation();
    const weekdayHours = new Map<string, BucketPopulation & { weekday: number; hour: number }>();
    const hoursOfDay = new Map<number, BucketPopulation & { hour: number }>();
    for (const facts of hourProjection.facts) {
        appendBucketPopulation(periodPopulation, facts, costMode);
        const { weekday, hour } = resolveUsageCalendarInstant(facts.startMs, timeZoneOffsetMinutes);
        const key = `${weekday}:${hour}`;
        const cell: BucketPopulation & { weekday: number; hour: number } = weekdayHours.get(key)
            ?? { weekday, hour, ...createBucketPopulation() };
        appendBucketPopulation(cell, facts, costMode);
        weekdayHours.set(key, cell);
        const dayCell: BucketPopulation & { hour: number } = hoursOfDay.get(hour)
            ?? { hour, ...createBucketPopulation() };
        appendBucketPopulation(dayCell, facts, costMode);
        hoursOfDay.set(hour, dayCell);
    }
    // A timed wait belongs to the period even though it contributes no busy time.
    for (const lane of intervals?.lanes ?? []) {
        if (!periodPopulation.busy.has(lane.agentId)
            && lane.waits.some(wait => wait.startMs < period.endMs && wait.endMs > period.startMs)) {
            periodPopulation.busy.set(lane.agentId, { busyMs: 0, peakParallel: 0 });
        }
    }
    const periodFigures = projectFigures(periodPopulation);
    // Context-only runtime observations currently encode absent accounting as zero.
    // The query has no measurement-presence marker, so zero cannot establish a
    // measured share or a context-only classification. Preserve nullable shares.
    const periodSummary: UsageAgentCalendar['periodSummary'] = { ...periodFigures, agents: periodFigures.agents.map(agent => ({ ...agent,
        shares: { tokens: resolveUsageCalendarShare(agent.metrics.tokens, periodFigures.totals.tokens),
            cost: agent.metrics.cost?.currency === periodFigures.totals.cost?.currency
                ? resolveUsageCalendarShare(agent.metrics.cost?.amountUsd ?? null, periodFigures.totals.cost?.amountUsd ?? null) : null } })) };
    // Dated spans stay on their real instants: the same sweep takes the maximum
    // across weeks, while Sessions are deduplicated from their witnessed Session ids.
    const weekdayHourBuckets = [...weekdayHours.values()].sort((left, right) => left.weekday - right.weekday || left.hour - right.hour)
        .map(cell => ({ weekday: cell.weekday, hour: cell.hour, ...projectFigures(cell) }));
    const hourOfDayBuckets = [...hoursOfDay.values()].sort((left, right) => left.hour - right.hour)
        .map(cell => ({ hour: cell.hour, ...projectFigures(cell) }));
    const dayNightActivity = projectDayNightActivity(input);
    const busyAgents = new Set(intervals?.lanes.filter(lane => lane.busy.length > 0).map(lane => lane.agentId));
    const accountingAgents = new Set([...periodPopulation.rows.map(row => row.agentId), ...periodPopulation.accounting.keys()]);
    const result: UsageAgentCalendar = { period, timeZoneOffsetMinutes, costMode, coverage, periodSummary, days, weeks, hours, weekdayHourBuckets, hourOfDayBuckets,
        agentActiveDays: projectActiveDays(days, new Map(periodFigures.agents.filter(agent => accountingAgents.has(agent.agentId))
            .map(agent => [agent.agentId, agent.coverage.accounting])), busyAgents, busyCoverage),
        weeklyAgentMix: projectWeeklyAgentMix(weeks),
        weeklyPeakParallel: weeks.flatMap(week => week.totals.peakParallel === null ? [] : [{ startMs: week.startMs, endMs: week.endMs, peak: week.totals.peakParallel, coverage: busyCoverage }]),
        dayNightActivity, machineKinds: { status: 'unavailable', reason: 'no_witnessed_kind' } };
    return result;
}

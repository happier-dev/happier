import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { UsageNightHoursV1Schema } from './usageWorkIntervals.js';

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

export type { Coverage, Figures, Leader, Leaders };

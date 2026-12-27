import { lazyZodSchema } from '../lazyZodSchema.js';
import { UsageAnalyticsBreakdownEntrySchema, UsageAnalyticsCoverageSchema,
  UsageAnalyticsSeriesBucketSchema, UsageAnalyticsTotalsSchema, UsageObservationCostSchema } from '../usage/usageAnalyticsContracts.js';
import { z } from '../zodRuntimePolicy.js';
import { TeamRefInputV1Schema } from './team.js';
import { TeamUsageBudgetV1Schema } from './teamUsageBudgetV1.js';

/** What a Team's owners and admins may see of one member's usage. The member alone chooses it, per Team. */
export const TEAM_USAGE_SHARING_LEVELS_V1 = ['none', 'totals', 'projects', 'sessions'] as const;
export const TeamUsageSharingLevelV1Schema = lazyZodSchema(() => z.enum(TEAM_USAGE_SHARING_LEVELS_V1));
export type TeamUsageSharingLevelV1 = z.infer<typeof TeamUsageSharingLevelV1Schema>;

export const TeamUsageSharingV1Schema = lazyZodSchema(() => z.object({
  level: TeamUsageSharingLevelV1Schema,
  /** Usage recorded outside Happier, or without proof that it ran in Happier, is shared only when true. */
  includeOutside: z.boolean(),
}));
export type TeamUsageSharingV1 = z.infer<typeof TeamUsageSharingV1Schema>;

/** The acting person's own choice, and the amount the Team's owners and admins set for them, if any. */
export const TeamOwnUsageSharingV1Schema = lazyZodSchema(() => z.extend(TeamUsageSharingV1Schema, {
  monthlyBudgetUsd: z.optional(z.number()),
}));
export type TeamOwnUsageSharingV1 = z.infer<typeof TeamOwnUsageSharingV1Schema>;

/** Always the acting person's own membership; there is no field that names somebody else's. */
export const TeamUsageSharingSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...TeamRefInputV1Schema.shape,
  level: TeamUsageSharingLevelV1Schema,
  includeOutside: z.boolean(),
}));
export type TeamUsageSharingSetInputV1 = z.infer<typeof TeamUsageSharingSetInputV1Schema>;

/**
 * Whole UTC days, both included. A finer or shifted period would show single turns, so it can't be asked for.
 * The Home counts only days that are over by its own clock; today is left out until tomorrow.
 */
export const TeamSharedUsageInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...TeamRefInputV1Schema.shape,
  firstDay: z.iso.date(),
  lastDay: z.iso.date(),
  /** Answers this one member only, with their Sessions when they share those. */
  accountId: z.optional(z.string().check(z.minLength(1))),
}).check(z.refine(({ firstDay, lastDay }) => firstDay <= lastDay, 'The first day must not be after the last day')));
export type TeamSharedUsageInputV1 = z.infer<typeof TeamSharedUsageInputV1Schema>;

// Usage values without the parts that name a record, a Session or a computer.
const TeamSharedUsageCostV1Schema = lazyZodSchema(() => z.omit(UsageObservationCostSchema,
  { reportedTotalId: true, reportedTotalContributionIds: true, breakdown: true }));
const TeamSharedUsageTotalsV1Schema = lazyZodSchema(() => z.strictObject({
  ...z.omit(UsageAnalyticsTotalsSchema, { context: true }).shape, cost: TeamSharedUsageCostV1Schema,
}));
const TeamSharedUsageDayV1Schema = lazyZodSchema(() => z.strictObject({
  ...z.omit(UsageAnalyticsSeriesBucketSchema, { context: true }).shape, cost: TeamSharedUsageCostV1Schema,
}));
const TeamSharedUsageEntryV1Schema = lazyZodSchema(() => z.strictObject({
  ...z.omit(UsageAnalyticsBreakdownEntrySchema, { context: true, latestContextUsedTokens: true, latestContextWindowTokens: true }).shape,
  cost: TeamSharedUsageCostV1Schema,
}));
/** Enough for `readUsageCoverageTotalBound`; the sources behind it name computers and stay with the member. */
const TeamSharedUsageCoverageV1Schema = lazyZodSchema(() => z.pick(UsageAnalyticsCoverageSchema, { status: true, reasons: true, range: true }));
const TeamSharedUsageAgentWeekV1Schema = lazyZodSchema(() => z.object({
  agents: z.array(TeamSharedUsageEntryV1Schema),
  coverage: TeamSharedUsageCoverageV1Schema,
}));

export const TeamSharedUsageV1Schema = lazyZodSchema(() => z.object({
  totals: TeamSharedUsageTotalsV1Schema,
  days: z.array(TeamSharedUsageDayV1Schema),
  agents: z.array(TeamSharedUsageEntryV1Schema),
  /** By Project key, from level `projects`. The key `unknown` is usage without a Project. Names: `teamUsageNamesV1.ts`. */
  projects: z.optional(z.array(TeamSharedUsageEntryV1Schema)),
  /** By Session id, at level `sessions` and only when one member was asked for. */
  sessions: z.optional(z.array(TeamSharedUsageEntryV1Schema)),
  coverage: TeamSharedUsageCoverageV1Schema,
  /** The latest two finished UTC weeks, on a whole-Team read for every member who shares. */
  agentWeeks: z.optional(z.object({ current: TeamSharedUsageAgentWeekV1Schema, previous: TeamSharedUsageAgentWeekV1Schema })),
}));
export type TeamSharedUsageV1 = z.infer<typeof TeamSharedUsageV1Schema>;

export const TeamSharedUsageMemberV1Schema = lazyZodSchema(() => z.object({
  accountId: z.string().check(z.minLength(1)),
  sharing: TeamUsageSharingV1Schema,
  /**
   * Null exactly when `sharing.level` is `none`: say "not shared", never 0. When the Home could not read a sharing
   * member, no event and coverage `unknown` say so: the amount is not known and the Team's total is "at least".
   */
  usage: z.nullable(TeamSharedUsageV1Schema),
}));
export type TeamSharedUsageMemberV1 = z.infer<typeof TeamSharedUsageMemberV1Schema>;

export const TeamSharedUsageResponseV1Schema = lazyZodSchema(() => z.object({
  members: z.array(TeamSharedUsageMemberV1Schema),
  /** What owners and admins set per month. Absent on a Home from before budgets. */
  budgets: z.optional(z.array(TeamUsageBudgetV1Schema)),
}));
export type TeamSharedUsageResponseV1 = z.infer<typeof TeamSharedUsageResponseV1Schema>;

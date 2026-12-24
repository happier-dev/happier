import { resolveUsageQueryPeriod } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsageBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import {
  TEAM_SHARED_USAGE_GET_ACTION_ID_V1,
  TEAM_USAGE_SHARING_GET_ACTION_ID_V1,
  TEAM_USAGE_SHARING_SET_ACTION_ID_V1,
} from '@happier-dev/protocol/teams/actionIdsV1';
import { TEAM_USAGE_NAME_LISTS_V1 } from '@happier-dev/protocol/teams/teamUsageNamesV1';
import type { TeamUsageBudgetV1 } from '@happier-dev/protocol/teams/teamUsageBudgetV1';
import {
  TEAM_USAGE_SHARING_LEVELS_V1,
  TeamOwnUsageSharingV1Schema,
  TeamSharedUsageResponseV1Schema,
  TeamUsageSharingV1Schema,
  type TeamOwnUsageSharingV1,
  type TeamSharedUsageMemberV1,
  type TeamUsageSharingLevelV1,
  type TeamUsageSharingSetInputV1,
  type TeamUsageSharingV1,
} from '@happier-dev/protocol/teams/teamUsageSharingV1';

import { getUsagePeriodDefinition, type UsagePeriod } from '@/sync/api/account/usagePeriods';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import type { UsageCalendarRange } from '@/sync/domains/usage/usageCalendarPresentation';

import { runTeamAction, type TeamActionOutcome } from './teamActionClient';
import { isTeamUsageNamesHome, readTeamSharedUsageNames, type TeamSharedUsageNames } from './teamUsageNames';

/**
 * What members share of their own usage with one Team, addressed to one explicit Home. The Home
 * decides who reads it (owners and admins) and cuts each member's answer to what that member chose;
 * the choice itself is only ever the acting person's own.
 */
type TeamReadParams = Readonly<{ scope: ServerAccountScope; address: TeamAddress; signal?: AbortSignal }>;

export type TeamSharedUsageRead = Readonly<{
  /** The days this answer covers, a day without usage included. */
  range: UsageCalendarRange;
  members: readonly TeamSharedUsageMemberV1[];
  /** The amounts set for this Team, none included; absent on a Home that doesn't keep any. */
  budgets?: readonly TeamUsageBudgetV1[];
}>;

export function readTeamUsageSharing(params: TeamReadParams): Promise<TeamActionOutcome<TeamOwnUsageSharingV1>> {
  return runTeamAction({
    scope: params.scope,
    actionId: TEAM_USAGE_SHARING_GET_ACTION_ID_V1,
    input: { v: 1, teamId: params.address.teamId },
    ...(params.signal ? { signal: params.signal } : {}),
    parse: (value) => TeamOwnUsageSharingV1Schema.parse(value),
  });
}

/** Which levels this Home lets a member choose. One from before the names knows only those without them. */
export async function readTeamUsageSharingLevels(params: TeamReadParams): Promise<TeamActionOutcome<readonly TeamUsageSharingLevelV1[]>> {
  const knowsNames = await isTeamUsageNamesHome(params.scope, params.address.teamId, params.signal);
  return { kind: 'succeeded', value: TEAM_USAGE_SHARING_LEVELS_V1.filter((level) => knowsNames || TEAM_USAGE_NAME_LISTS_V1[level].length === 0) };
}

/** Saving is the person's own confirmation, so no second one follows. */
export function setTeamUsageSharing(
  params: TeamReadParams & Pick<TeamUsageSharingSetInputV1, 'level' | 'includeOutside'>,
): Promise<TeamActionOutcome<TeamUsageSharingV1>> {
  return runTeamAction({
    scope: params.scope,
    actionId: TEAM_USAGE_SHARING_SET_ACTION_ID_V1,
    approval: 'surface_confirmed',
    input: { v: 1, teamId: params.address.teamId, level: params.level, includeOutside: params.includeOutside },
    parse: (value) => TeamUsageSharingV1Schema.parse(value),
  });
}

const utcDay = (atMs: number) => new Date(atMs).toISOString().slice(0, 10);

/**
 * The days a Team is asked for: whole UTC ones, the same for every reader, and only days that are over. A running day
 * would show single turns to whoever compares two answers, so the Home leaves it out too.
 */
export function resolveTeamSharedUsageRange(period: TeamSharedUsagePeriod): UsageCalendarRange & Readonly<{ startMs: number }> {
  const endMs = resolveUsageBucketBounds('day', Date.now(), 0).bucketStartMs;
  // Only `all` has no first day, and it is not one of these periods.
  const { startMs = endMs } = resolveUsageQueryPeriod({ period: { relative: period }, timeZoneOffsetMinutes: 0 }, endMs - 1);
  return { startMs, endMs, granularity: getUsagePeriodDefinition(period).granularity, timeZoneOffsetMinutes: 0 };
}

/** The finished days of the running UTC month; none on its first. */
export function resolveTeamSharedUsageMonthRange(): UsageCalendarRange & Readonly<{ startMs: number }> {
  const nowMs = Date.now();
  return { startMs: resolveUsageBucketBounds('month', nowMs, 0).bucketStartMs, endMs: resolveUsageBucketBounds('day', nowMs, 0).bucketStartMs,
    granularity: 'day', timeZoneOffsetMinutes: 0 };
}

async function readTeamSharedUsage(
  params: TeamReadParams & Readonly<{ range: UsageCalendarRange & Readonly<{ startMs: number }>; accountId?: string }>,
): Promise<TeamActionOutcome<TeamSharedUsageRead>> {
  const { range } = params;
  return runTeamAction({
    scope: params.scope,
    actionId: TEAM_SHARED_USAGE_GET_ACTION_ID_V1,
    input: { v: 1, teamId: params.address.teamId, firstDay: utcDay(range.startMs), lastDay: utcDay(range.endMs - 1),
      ...(params.accountId ? { accountId: params.accountId } : {}) },
    ...(params.signal ? { signal: params.signal } : {}),
    parse: (value) => {
      const { members, budgets } = TeamSharedUsageResponseV1Schema.parse(value);
      return { range, members, ...(budgets ? { budgets } : {}) };
    },
  });
}

/** The Home answers in whole days between two dates, so the page offers every period with a known first day and more than one. */
export const TEAM_SHARED_USAGE_PERIODS = ['7days', '30days', '90days', 'year'] as const satisfies readonly UsagePeriod[];
export type TeamSharedUsagePeriod = (typeof TEAM_SHARED_USAGE_PERIODS)[number];

/** One reader per period: `useTeamPlanRead` keeps and shares an answer per reader. */
export const TEAM_SHARED_USAGE_READERS: Readonly<Record<TeamSharedUsagePeriod,
  (params: TeamReadParams) => Promise<TeamActionOutcome<TeamSharedUsageRead>>>> = {
  '7days': (params) => readTeamSharedUsage({ ...params, range: resolveTeamSharedUsageRange('7days') }),
  '30days': (params) => readTeamSharedUsage({ ...params, range: resolveTeamSharedUsageRange('30days') }),
  '90days': (params) => readTeamSharedUsage({ ...params, range: resolveTeamSharedUsageRange('90days') }),
  year: (params) => readTeamSharedUsage({ ...params, range: resolveTeamSharedUsageRange('year') }),
};

/** What the month's budgets are held against. */
export const readTeamSharedUsageMonth = (params: TeamReadParams) => readTeamSharedUsage({ ...params, range: resolveTeamSharedUsageMonthRange() });

/** One member's own numbers with their Sessions. Every opened member keeps one reader per period, as above. */
const memberReaders = new Map<string, (params: TeamReadParams) => Promise<TeamActionOutcome<TeamSharedUsageRead>>>();
export function teamSharedUsageMemberReader(accountId: string, period: TeamSharedUsagePeriod) {
  const key = JSON.stringify([accountId, period]);
  const reader = memberReaders.get(key) ?? ((params: TeamReadParams) => readTeamSharedUsage({ ...params, range: resolveTeamSharedUsageRange(period), accountId }));
  memberReaders.set(key, reader);
  return reader;
}

/** One member's names with their Session titles. */
const memberNameReaders = new Map<string, (params: TeamReadParams) => Promise<TeamActionOutcome<TeamSharedUsageNames>>>();
export function teamSharedUsageMemberNamesReader(accountId: string) {
  const reader = memberNameReaders.get(accountId) ?? ((params: TeamReadParams) => readTeamSharedUsageNames({ ...params, accountId }));
  memberNameReaders.set(accountId, reader);
  return reader;
}

import type { TeamErrorCodeV1 } from '@happier-dev/protocol/teams';
import { TEAM_USAGE_SHARING_LEVELS_V1, TeamUsageSharingLevelV1Schema, type TeamSharedUsageInputV1, type TeamSharedUsageResponseV1, type TeamSharedUsageV1, type TeamOwnUsageSharingV1,
    type TeamUsageSharingSetInputV1, type TeamUsageSharingV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';
import { TEAM_USAGE_NAME_LISTS_V1, type TeamUsageNameListV1 } from '@happier-dev/protocol/teams/teamUsageNamesV1';
import { resolveUsageQueryPeriod } from '@happier-dev/protocol/inputs/usageQuery';
import { createEmptyUsageCost, createEmptyUsageTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { UsageAnalyticsQueryRequestSchema, type UsageAnalyticsQueryResponse, type UsageObservationCost } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { serializeUsageCostBasis } from '@happier-dev/protocol/usage/usageCostFacts';

import { queryUsageAnalyticsBatch } from '@/app/usage/query/queryUsageAnalyticsBatch';
import { AccountStatus } from '@/storage/enums.generated';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

import { acquireTeamMutationLockInTx, qualifyTeamOperationAuthenticationInTx, resolveTeamActorContextInTx,
    type TeamOperationAuthenticationContext } from './actorContext';
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from './memberships/effectiveMembership';
import { acquireTeamMutationAccountAdmissionInTx } from './memberships/sessionAccessEffects';
import { readStoredTeamPolicyDocument } from './storedPolicyDocument';
import { publishTeamChangedInTx } from './teamChanges';
import { toTeamViewer } from './viewer';

/**
 * What a member shares of their own usage with one Team.
 *
 * The choice and the names it covers (`usageNames.ts`) are columns of that person's
 * membership, so they end with the membership. Only the person changes it. Owners and admins never read stored
 * copies: each read takes the current choices and folds then, so withdrawing
 * also covers days that were shared before.
 */
export type TeamUsageActor = Readonly<{ teamId: string; actorAccountId: string; authentication: TeamOperationAuthenticationContext }>;
type Denied = Readonly<{ ok: false; error: TeamErrorCodeV1 }>;

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
/** When the current UTC day began: everything before it is over and visible. */
export const startOfUtcDay = (at: number) => Math.floor(at / DAY_MS) * DAY_MS;
export const SHARING_SELECT = { usageSharingLevel: true, usageSharingIncludesOutside: true } as const;

/** The choices that cover names. */
export const SHARES_USAGE_NAMES_WHERE = {
    usageSharingLevel: { in: TEAM_USAGE_SHARING_LEVELS_V1.filter(level => TEAM_USAGE_NAME_LISTS_V1[level].length > 0) },
};
const NO_USAGE_NAMES = { usageProjectNames: null, usageSessionTitles: null, usageNamesAt: null } as const;

export function projectSharing(row: Readonly<{ usageSharingLevel: string; usageSharingIncludesOutside: boolean }>): TeamUsageSharingV1 {
    return { level: TeamUsageSharingLevelV1Schema.parse(row.usageSharingLevel), includeOutside: row.usageSharingIncludesOutside };
}

/**
 * The acting person's own membership, as for leaving: also when it is suspended
 * or the Team is archived. The choice opens nothing then: only effective
 * members of a Team that isn't archived are read.
 */
export async function readOwnMembershipInTx(tx: Tx, input: TeamUsageActor) {
    const context = await resolveTeamActorContextInTx(tx, input);
    if (!context?.membership) return { ok: false as const, error: 'team_not_found' as const };
    if (context.accountStatus !== AccountStatus.active) return { ok: false as const, error: 'team_forbidden' as const };
    const qualified = await qualifyTeamOperationAuthenticationInTx(tx, { context, ...input.authentication });
    if (!qualified.ok) return qualified;
    const row = await tx.teamMembership.findUniqueOrThrow({ where: { id: context.membership.id }, select: { id: true, ...SHARING_SELECT } });
    return { ok: true as const, id: row.id, sharing: projectSharing(row), viewRoster: context.capabilities.viewRoster };
}

export async function readOwnTeamUsageSharingInTx(tx: Tx, input: TeamUsageActor): Promise<Readonly<{ ok: true; sharing: TeamOwnUsageSharingV1 }> | Denied> {
    const own = await readOwnMembershipInTx(tx, input);
    if (!own.ok) return own;
    const budget = (await readUsageBudgetsInTx(tx, input.teamId))
        .find(({ subject }) => subject.kind === 'member' && subject.accountId === input.actorAccountId);
    return { ok: true, sharing: { ...own.sharing, ...(budget ? { monthlyBudgetUsd: budget.monthlyUsd } : {}) } };
}

async function readUsageBudgetsInTx(tx: Tx, teamId: string) {
    const { managedDefaults } = await tx.team.findUniqueOrThrow({ where: { id: teamId }, select: { managedDefaults: true } });
    return readStoredTeamPolicyDocument(managedDefaults).usageBudgets;
}

export async function setOwnTeamUsageSharingInTx(
    tx: Tx, input: TeamUsageActor & Pick<TeamUsageSharingSetInputV1, 'level' | 'includeOutside'>,
): Promise<Readonly<{ ok: true; sharing: TeamUsageSharingV1 }> | Denied> {
    const recheckAdmission = await acquireTeamMutationAccountAdmissionInTx(tx, {
        teamId: input.teamId, accountIds: [input.actorAccountId], discussions: 'unchanged',
    });
    await acquireTeamMutationLockInTx(tx, input.teamId);
    await recheckAdmission();
    const own = await readOwnMembershipInTx(tx, input);
    if (!own.ok) return own;
    const { level, includeOutside } = input;
    if (own.sharing.level !== level || own.sharing.includeOutside !== includeOutside) {
        // A narrower choice takes its names back with it. What stays was written for the old choice, so the App owes a new write.
        const covered = TEAM_USAGE_NAME_LISTS_V1[level];
        const takesBackOutside = own.sharing.includeOutside && !includeOutside;
        await tx.teamMembership.update({ where: { id: own.id }, select: { id: true }, data: {
            usageSharingLevel: level, usageSharingIncludesOutside: includeOutside, usageNamesAt: null,
            ...(takesBackOutside || !covered.includes('projects') ? { usageProjectNames: null } : {}),
            ...(takesBackOutside || !covered.includes('sessions') ? { usageSessionTitles: null } : {}),
        } });
        // An open Team usage page reads again.
        await publishTeamChangedInTx(tx, { teamId: input.teamId, discussions: 'unchanged' });
    }
    return { ok: true, sharing: { level, includeOutside } };
}

/** The Account's names are readable text or sealed, as its mode was. Its App writes them again in the new one. */
export async function clearTeamUsageNamesOfAccountInTx(tx: Tx, accountId: string): Promise<void> {
    await tx.teamMembership.updateMany({ where: { accountId, ...SHARES_USAGE_NAMES_WHERE }, data: NO_USAGE_NAMES });
}

/** Shared usage and its names are for the Team's effective owners and admins, under the Team's sign-in rule. */
export async function admitSharedUsageReaderInTx(tx: Tx, input: TeamUsageActor): Promise<Readonly<{ ok: true }> | Denied> {
    const context = await resolveTeamActorContextInTx(tx, input);
    if (!context || !toTeamViewer(context)) return { ok: false, error: 'team_not_found' };
    if (!context.capabilities.manageMembers) return { ok: false, error: 'team_forbidden' };
    return await qualifyTeamOperationAuthenticationInTx(tx, { context, ...input.authentication });
}

export async function readSharedTeamUsage(
    input: TeamUsageActor & SharedUsageDays,
): Promise<Readonly<{ ok: true; usage: TeamSharedUsageResponseV1 }> | Denied> {
    const access = await inReadSnapshot(async tx => {
        const admitted = await admitSharedUsageReaderInTx(tx, input);
        if (!admitted.ok) return admitted;
        return { ok: true as const, budgets: await readUsageBudgetsInTx(tx, input.teamId), memberships: await tx.teamMembership.findMany({
            where: { teamId: input.teamId, ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE, ...(input.accountId === undefined ? {} : { accountId: input.accountId }) },
            select: { accountId: true, ...SHARING_SELECT }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }) };
    });
    if (!access.ok) return access;
    const members = await foldTeamSharedUsage(access.memberships, input, input.accountId === undefined);
    const memberIds = new Set(members.map(({ accountId }) => accountId));
    const budgets = access.budgets.filter(({ subject }) => subject.kind !== 'member' || memberIds.has(subject.accountId));
    return { ok: true, usage: { members, budgets } };
}

type SharedUsageDays = Pick<TeamSharedUsageInputV1, 'firstDay' | 'lastDay' | 'accountId'> & Readonly<{ isReaderClosed: () => boolean }>;

/** What each of these members shares now. Who may learn it is the caller's decision. */
export async function foldTeamSharedUsage(memberships: readonly Readonly<{ accountId: string; usageSharingLevel: string; usageSharingIncludesOutside: boolean }>[],
    input: SharedUsageDays, includeAgentWeeks = false): Promise<TeamSharedUsageResponseV1['members']> {
    // Whole UTC days that are over: a finer or shifted period, or today's running total, would show single turns.
    const today = startOfUtcDay(Date.now());
    const toFinishedDay = (at: number) => Math.min(Math.max(0, at), today);
    const range = { startMs: toFinishedDay(Date.parse(input.firstDay)), endMs: toFinishedDay(Date.parse(input.lastDay) + DAY_MS) };
    const weeks = includeAgentWeeks && range.endMs === today ? {
        current: { startMs: today - WEEK_MS, endMs: today },
        previous: { startMs: today - 2 * WEEK_MS, endMs: today - WEEK_MS },
    } : undefined;
    const members: TeamSharedUsageResponseV1['members'] = [];
    // One after the other: a large Team must not take the Home's database connections from everybody else.
    for (const membership of memberships) {
        const sharing = projectSharing(membership);
        members.push({ accountId: membership.accountId, sharing,
            usage: sharing.level === 'none' ? null : await foldSharedUsage(membership.accountId, sharing, input, range, weeks).catch(error => {
                if (input.isReaderClosed()) throw error;
                warn({ module: 'teams', error }, 'A Team member\'s shared usage could not be read');
                return UNREAD_USAGE;
            }) });
    }
    return members;
}

/** The fold of the member's own usage page, cut to what their choice shows. */
async function foldSharedUsage(accountId: string, sharing: TeamUsageSharingV1,
    input: SharedUsageDays, dateRange: Readonly<{ startMs: number; endMs: number }>,
    weeks: Readonly<Record<'current' | 'previous', typeof dateRange>> | undefined): Promise<TeamSharedUsageV1> {
    const covered = TEAM_USAGE_NAME_LISTS_V1[sharing.level];
    const withProjects = covered.includes('projects');
    // One member's Sessions are too many for a whole Team's answer.
    const withSessions = covered.includes('sessions') && input.accountId !== undefined;
    const totalQuery = {
        dateRange,
        granularity: 'day',
        breakdowns: ['agent', ...(withProjects ? ['project'] : []), ...(withSessions ? ['session'] : [])], topLimit: Number.MAX_SAFE_INTEGER,
    };
    const weekQuery = (dateRange: typeof totalQuery.dateRange) => ({
        dateRange, granularity: 'day', breakdowns: ['agent'], topLimit: Number.MAX_SAFE_INTEGER, includeSeries: false,
    });
    const [main, current, previous] = await readMemberUsage(accountId, sharing,
        weeks ? [totalQuery, weekQuery(weeks.current), weekQuery(weeks.previous)] : [totalQuery], input.isReaderClosed);
    if (!main?.coverage) throw new Error('A sharing Team member\'s usage has no coverage');
    const { totals, series, breakdowns, coverage } = main;
    const sharedCoverage = ({ status, reasons, range }: NonNullable<UsageAnalyticsQueryResponse['coverage']>) => ({ status, reasons, range });
    const agentWeek = (week: typeof current) => week?.coverage ? {
        agents: (week.breakdowns?.agent ?? []).map(cutToTotals), coverage: sharedCoverage(week.coverage),
    } : null;
    const currentWeek = agentWeek(current);
    const previousWeek = agentWeek(previous);
    return {
        totals: cutToTotals(totals), days: (series ?? []).map(cutToTotals), agents: (breakdowns?.agent ?? []).map(cutToTotals),
        ...(withProjects ? { projects: (breakdowns?.project ?? []).map(cutToTotals) } : {}),
        ...(withSessions ? { sessions: (breakdowns?.session ?? []).map(cutToTotals) } : {}),
        coverage: sharedCoverage(coverage),
        ...(currentWeek && previousWeek ? { agentWeeks: { current: currentWeek, previous: previousWeek } } : {}),
    };
}

/** One reading of a member's own usage, always within what they chose about use outside Happier. */
async function readMemberUsage(accountId: string, sharing: TeamUsageSharingV1, queries: readonly object[], isReaderClosed: () => boolean) {
    const requests = queries.map(query => UsageAnalyticsQueryRequestSchema.parse({ ...query, timeZoneOffsetMinutes: 0,
        // `unknown` is not proof of Happier, so it needs the same consent as use outside it.
        ...(sharing.includeOutside ? {} : { filters: { execution: 'happier' } }) }));
    const batch = await queryUsageAnalyticsBatch(accountId, { queries: requests, includeContributions: false }, requests, isReaderClosed);
    const values = batch.results.map(result => 'value' in result ? result.value : undefined);
    if (!values[0]) throw new Error('A sharing Team member\'s usage could not be read');
    return [values[0], ...values.slice(1)] as const;
}

/** Keys for the member's selected name lists, over the longest period a Team page can show. */
export async function readSharedUsageKeys(accountId: string, sharing: TeamUsageSharingV1,
    lists: readonly TeamUsageNameListV1[], isReaderClosed: () => boolean): Promise<Readonly<{ projects: string[]; sessions: string[] }>> {
    const [value] = await readMemberUsage(accountId, sharing, [{
        dateRange: resolveUsageQueryPeriod({ period: { relative: 'year' }, timeZoneOffsetMinutes: 0 }, startOfUtcDay(Date.now()) - 1),
        breakdowns: lists.map(list => list === 'projects' ? 'project' : 'session'),
        topLimit: Number.MAX_SAFE_INTEGER, includeSeries: false,
    }], isReaderClosed);
    const keysOf = (rows: readonly { key: string }[] | undefined) => (rows ?? []).map(row => row.key).filter(key => key !== 'unknown');
    return { projects: keysOf(value.breakdowns?.project), sessions: keysOf(value.breakdowns?.session) };
}

/** One member's failed read leaves the others visible. Unknown coverage keeps it from reading as zero. */
const UNREAD_USAGE: TeamSharedUsageV1 = {
    totals: cutToTotals({ eventCount: 0, tokens: createEmptyUsageTokens(), cost: createEmptyUsageCost() }),
    days: [], agents: [], coverage: { status: 'unknown', reasons: [], range: { complete: false } },
};

/** Removes what names a record or shows one Session's context; the serializer refuses a missed field. */
function cutToTotals<T extends { cost: UsageObservationCost; context?: unknown;
    latestContextUsedTokens?: unknown; latestContextWindowTokens?: unknown }>(value: T) {
    const { context: _context, latestContextUsedTokens: _used, latestContextWindowTokens: _window, cost, ...shared } = value;
    const { reportedTotalId: _total, reportedTotalContributionIds: _scope, breakdown: _parts, ...money } = serializeUsageCostBasis(cost, 'auto');
    return { ...shared, cost: money };
}

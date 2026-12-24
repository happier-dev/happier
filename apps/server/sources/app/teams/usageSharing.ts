import type { TeamErrorCodeV1 } from '@happier-dev/protocol/teams';
import { TeamUsageSharingLevelV1Schema, type TeamSharedUsageInputV1, type TeamSharedUsageResponseV1, type TeamSharedUsageV1,
    type TeamUsageSharingSetInputV1, type TeamUsageSharingV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';
import { createEmptyUsageCost, createEmptyUsageTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { UsageAnalyticsQueryRequestSchema, type UsageObservationCost } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { serializeUsageCostBasis } from '@happier-dev/protocol/usage/usageCostFacts';

import { queryUsageAnalyticsBatch } from '@/app/usage/query/queryUsageAnalyticsBatch';
import { AccountStatus } from '@/storage/enums.generated';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

import { acquireTeamMutationLockInTx, qualifyTeamOperationAuthenticationInTx, resolveTeamActorContextInTx,
    type TeamOperationAuthenticationContext } from './actorContext';
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from './memberships/effectiveMembership';
import { acquireTeamMutationAccountAdmissionInTx } from './memberships/sessionAccessEffects';
import { publishTeamChangedInTx } from './teamChanges';
import { toTeamViewer } from './viewer';

/**
 * What a member shares of their own usage with one Team.
 *
 * The choice is two columns of that person's membership, so it ends with the
 * membership. Only the person changes it. Owners and admins never read stored
 * copies: each read takes the current choices and folds then, so withdrawing
 * also covers days that were shared before.
 */
type Actor = Readonly<{ teamId: string; actorAccountId: string; authentication: TeamOperationAuthenticationContext }>;
type Denied = Readonly<{ ok: false; error: TeamErrorCodeV1 }>;

const DAY_MS = 86_400_000;
const SHARING_SELECT = { usageSharingLevel: true, usageSharingIncludesOutside: true } as const;

function projectSharing(row: Readonly<{ usageSharingLevel: string; usageSharingIncludesOutside: boolean }>): TeamUsageSharingV1 {
    return { level: TeamUsageSharingLevelV1Schema.parse(row.usageSharingLevel), includeOutside: row.usageSharingIncludesOutside };
}

/**
 * The acting person's own membership, as for leaving: also when it is suspended
 * or the Team is archived. The choice opens nothing then: only effective
 * members of a Team that isn't archived are read.
 */
async function readOwnMembershipInTx(tx: Tx, input: Actor) {
    const context = await resolveTeamActorContextInTx(tx, input);
    if (!context?.membership) return { ok: false as const, error: 'team_not_found' as const };
    if (context.accountStatus !== AccountStatus.active) return { ok: false as const, error: 'team_forbidden' as const };
    const qualified = await qualifyTeamOperationAuthenticationInTx(tx, { context, ...input.authentication });
    if (!qualified.ok) return qualified;
    const row = await tx.teamMembership.findUniqueOrThrow({ where: { id: context.membership.id }, select: { id: true, ...SHARING_SELECT } });
    return { ok: true as const, id: row.id, sharing: projectSharing(row) };
}

export async function readOwnTeamUsageSharingInTx(tx: Tx, input: Actor): Promise<Readonly<{ ok: true; sharing: TeamUsageSharingV1 }> | Denied> {
    const own = await readOwnMembershipInTx(tx, input);
    return own.ok ? { ok: true, sharing: own.sharing } : own;
}

export async function setOwnTeamUsageSharingInTx(
    tx: Tx, input: Actor & Pick<TeamUsageSharingSetInputV1, 'level' | 'includeOutside'>,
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
        await tx.teamMembership.update({ where: { id: own.id },
            data: { usageSharingLevel: level, usageSharingIncludesOutside: includeOutside }, select: { id: true } });
        // An open Team usage page reads again.
        await publishTeamChangedInTx(tx, { teamId: input.teamId, discussions: 'unchanged' });
    }
    return { ok: true, sharing: { level, includeOutside } };
}

export async function readSharedTeamUsage(
    input: Actor & Pick<TeamSharedUsageInputV1, 'firstDay' | 'lastDay'> & Readonly<{ isReaderClosed: () => boolean }>,
): Promise<Readonly<{ ok: true; usage: TeamSharedUsageResponseV1 }> | Denied> {
    const access = await inReadSnapshot(async tx => {
        const context = await resolveTeamActorContextInTx(tx, input);
        if (!context || !toTeamViewer(context)) return { ok: false as const, error: 'team_not_found' as const };
        if (!context.capabilities.manageMembers) return { ok: false as const, error: 'team_forbidden' as const };
        const qualified = await qualifyTeamOperationAuthenticationInTx(tx, { context, ...input.authentication });
        if (!qualified.ok) return qualified;
        return { ok: true as const, memberships: await tx.teamMembership.findMany({
            where: { teamId: input.teamId, ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE },
            select: { accountId: true, ...SHARING_SELECT }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }) };
    });
    if (!access.ok) return access;
    const members: TeamSharedUsageResponseV1['members'] = [];
    // One after the other: a large Team must not take the Home's database connections from everybody else.
    for (const membership of access.memberships) {
        const sharing = projectSharing(membership);
        members.push({ accountId: membership.accountId, sharing,
            usage: sharing.level === 'none' ? null : await foldSharedUsage(membership.accountId, sharing, input).catch(error => {
                if (input.isReaderClosed()) throw error;
                warn({ module: 'teams', error }, 'A Team member\'s shared usage could not be read');
                return UNREAD_USAGE;
            }) });
    }
    return { ok: true, usage: { members } };
}

/** The fold of the member's own usage page, cut to what the Totals level shows. */
async function foldSharedUsage(accountId: string, sharing: TeamUsageSharingV1,
    input: Parameters<typeof readSharedTeamUsage>[0]): Promise<TeamSharedUsageV1> {
    // Whole UTC days that are over: a finer or shifted period, or today's running total, would show single turns.
    const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    const toFinishedDay = (at: number) => Math.min(Math.max(0, at), today);
    const query = UsageAnalyticsQueryRequestSchema.parse({
        dateRange: { startMs: toFinishedDay(Date.parse(input.firstDay)), endMs: toFinishedDay(Date.parse(input.lastDay) + DAY_MS) },
        timeZoneOffsetMinutes: 0, granularity: 'day',
        breakdowns: ['agent'], topLimit: Number.MAX_SAFE_INTEGER,
        // `unknown` is not proof of Happier, so it needs the same consent as use outside it.
        ...(sharing.includeOutside ? {} : { filters: { execution: 'happier' } }),
    });
    const batch = await queryUsageAnalyticsBatch(accountId, { queries: [query], includeContributions: false }, [query], input.isReaderClosed);
    const result = batch.results[0];
    if (!result || 'error' in result || !result.value.coverage) throw new Error('A sharing Team member\'s usage could not be read');
    const { totals, series, breakdowns, coverage } = result.value;
    return {
        totals: cutToTotals(totals), days: (series ?? []).map(cutToTotals), agents: (breakdowns?.agent ?? []).map(cutToTotals),
        coverage: { status: coverage.status, reasons: coverage.reasons, range: coverage.range },
    };
}

/** One member's failed read leaves the others visible. Unknown coverage keeps it from reading as zero. */
const UNREAD_USAGE: TeamSharedUsageV1 = {
    totals: cutToTotals({ eventCount: 0, tokens: createEmptyUsageTokens(), cost: createEmptyUsageCost() }),
    days: [], agents: [], coverage: { status: 'unknown', reasons: [], range: { complete: false } },
};

/** Removes what names a record or shows one Session's context; the serializer refuses a missed field. */
function cutToTotals<T extends { cost: UsageObservationCost; context?: unknown }>(value: T) {
    const { context: _context, cost, ...shared } = value;
    const { reportedTotalId: _total, reportedTotalContributionIds: _scope, breakdown: _parts, ...money } = serializeUsageCostBasis(cost, 'auto');
    return { ...shared, cost: money };
}

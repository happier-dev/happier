import { AccountNoticeArtifactBodyV1Schema, type TeamUsageBudgetNoticeV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { isOverTeamUsageBudgetV1, readTeamUsageBudgetCostV1, readTeamUsageBudgetUsdV1 } from '@happier-dev/protocol/teams/teamSharedUsageCostV1';

import { ACCOUNT_DISPLAY_PROFILE_SELECT, resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { writeAccountNotice } from '@/app/activity/writeAccountNotice';
import { qualifyTeamAuthenticationInTx } from '@/app/auth/entry/qualifyTeamAuthentication';
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { db } from '@/storage/db';
import { TeamRole } from '@/storage/enums.generated';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from './memberships/effectiveMembership';
import { readStoredTeamPolicyDocument } from './storedPolicyDocument';
import { foldTeamSharedUsage, SHARING_SELECT, startOfUtcDay } from './usageSharing';

const logModule = 'team-usage-budget';
/** The last finished day this Home has checked. */
const CHECKED_DAY_KEY = 'team-usage-budget.checked.v1';
/** What the App says in its own language (`teamUsageBudgetNoticeText.ts`), for an App that can't. */
function title({ about, teamName, memberName, monthlyUsd, incompleteHistory }: TeamUsageBudgetNoticeV1): string {
    if (monthlyUsd === undefined) return `A usage budget in ${teamName} is used up`;
    const message = about === 'team' ? `${teamName} is over its budget`
        : about === 'self' ? `You are over your budget in ${teamName}` : `${memberName ?? 'A member'} is over their budget in ${teamName}`;
    return incompleteHistory ? `${message}. Usage history is incomplete.` : message;
}

/**
 * Tells about amounts the shared usage has passed: owners and admins about each, a member about their own. Shared usage
 * holds finished days, so once a day is enough, and the month is the one that the last finished day belongs to.
 */
export async function sendDueTeamUsageBudgetNotices(env: NodeJS.ProcessEnv, now: Date): Promise<void> {
    if (!isServerFeatureEnabledForRequest('teams', env)) return;
    const lastDay = new Date(startOfUtcDay(now.getTime()) - 1).toISOString().slice(0, 10);
    if ((await db.simpleCache.findUnique({ where: { key: CHECKED_DAY_KEY }, select: { value: true } }))?.value === lastDay) return;
    const teams = await db.team.findMany({ where: { archivedAt: null }, select: { id: true, name: true, managedDefaults: true, authenticationPolicy: true } });
    let allTeamsChecked = true;
    for (const team of teams) {
        try {
            await notifyTeam(env, team, lastDay);
        } catch (error) {
            allTeamsChecked = false;
            warn({ module: logModule, error }, 'A Team\'s usage budgets could not be checked');
        }
    }
    if (allTeamsChecked) await remember(CHECKED_DAY_KEY, lastDay);
}

async function notifyTeam(env: NodeJS.ProcessEnv, team: Readonly<{ id: string; name: string; managedDefaults: unknown; authenticationPolicy: unknown }>, lastDay: string): Promise<void> {
    // The Home can't tell which members' keys are one Project; only the App reads their names.
    const budgets = readStoredTeamPolicyDocument(team.managedDefaults).usageBudgets
        .flatMap(({ subject, monthlyUsd }) => subject.kind === 'project' ? [] : [{ subject, monthlyUsd }]);
    if (budgets.length === 0) return;
    const month = lastDay.slice(0, 7);
    const memberships = await db.teamMembership.findMany({ where: { teamId: team.id, ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE },
        select: { id: true, accountId: true, role: true, ...SHARING_SELECT, account: { select: ACCOUNT_DISPLAY_PROFILE_SELECT } } });
    const amounts = budgets.flatMap(budget => {
        const { subject } = budget;
        const member = subject.kind === 'member' ? memberships.find(({ accountId }) => accountId === subject.accountId) : undefined;
        return subject.kind === 'member' && !member ? []
            : [{ ...budget, member, key: `team-usage-budget.notice.v1:${month}:${team.id}:${member?.id ?? 'team'}:${budget.monthlyUsd}` }];
    });
    const sent = new Set((await db.simpleCache.findMany({ where: { key: { in: amounts.map(({ key }) => key) } }, select: { key: true } })).map(({ key }) => key));
    const pending = amounts.filter(({ key }) => !sent.has(key));
    if (pending.length === 0) return;
    const wholeTeam = pending.some(({ subject }) => subject.kind === 'team');
    const members = await foldTeamSharedUsage(memberships.filter(membership => wholeTeam || pending.some(({ member }) => member === membership)),
        { firstDay: `${month}-01`, lastDay, isReaderClosed: () => false });
    const over = pending.flatMap(budget => {
        const used = readTeamUsageBudgetCostV1(budget.subject, members);
        return used !== null && isOverTeamUsageBudgetV1(budget, readTeamUsageBudgetUsdV1(used))
            ? [{ ...budget, incompleteHistory: used.bound === 'partial' }] : [];
    });
    if (over.length === 0) return;
    const administrators = memberships.filter(({ role }) => role === TeamRole.owner || role === TeamRole.admin).map(({ accountId }) => accountId);
    const facts = { teamId: team.id, teamName: team.name, month };
    // A notice can't ask for the Team's own sign-in. Without any sign-in the answer is the same for everybody.
    const { status } = await inReadSnapshot(tx => qualifyTeamAuthenticationInTx(tx, { env, team, accountId: memberships[0]!.accountId,
        verifiedCredentialEvidence: undefined, operationContext: { kind: 'present_user' } }));
    if (status !== 'satisfied') {
        const people = new Set([...administrators, ...over.flatMap(({ member }) => member ? [member.accountId] : [])]);
        let told = false;
        for (const accountId of people) told = await notify(accountId, { ...facts, about: administrators.includes(accountId) ? 'team' : 'self' }) || told;
        if (told) for (const { key } of over) await remember(key, 'sent');
        return;
    }
    for (const { monthlyUsd, member, key, incompleteHistory } of over) {
        const budgetFacts = { ...facts, monthlyUsd, ...(incompleteHistory ? { incompleteHistory: true as const } : {}) };
        const memberName = member && resolveAccountDisplayLabelV1(member.account);
        const told = member ? [await notify(member.accountId, { ...budgetFacts, about: 'self' })] : [];
        for (const accountId of administrators) {
            if (accountId === member?.accountId) continue;
            told.push(await notify(accountId, { ...budgetFacts, ...(member ? { about: 'member', ...(memberName ? { memberName } : {}) } : { about: 'team' }) }));
        }
        if (told.includes(true)) await remember(key, 'sent');
    }
}

/** One person's failed notice leaves the others theirs. */
async function notify(accountId: string, teamUsageBudget: TeamUsageBudgetNoticeV1): Promise<boolean> {
    try {
        return await writeAccountNotice({ accountId, title: title(teamUsageBudget), logModule, body: AccountNoticeArtifactBodyV1Schema.parse({
            v: 1, source: { kind: 'host', topic: 'team_usage_budget' }, type: 'update', resolved: false, teamUsageBudget }) }) !== null;
    } catch (error) {
        warn({ module: logModule, error }, 'Inbox notice skipped');
        return false;
    }
}

const remember = (key: string, value: string) =>
    inTx(tx => tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value }, select: { key: true } }));

import { AccountNoticeArtifactBodyV1Schema, type TeamUsageBudgetNoticeV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { isOverTeamUsageBudgetV1, readTeamUsageBudgetCostV1, readTeamUsageBudgetUsdV1 } from '@happier-dev/protocol/teams/teamSharedUsageCostV1';

import { ACCOUNT_DISPLAY_PROFILE_SELECT, resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { writeAccountNoticeInTx } from '@/app/activity/writeAccountNotice';
import { qualifyTeamAuthenticationInTx } from '@/app/auth/entry/qualifyTeamAuthentication';
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { db } from '@/storage/db';
import { TeamRole } from '@/storage/enums.generated';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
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
 * holds finished days, so once a day is enough. Only the month of the last finished day is checked.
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
    if (allTeamsChecked) await inTx(tx => remember(tx, CHECKED_DAY_KEY, lastDay));
}

type BudgetDelivery = Readonly<{ key: string; recipients: readonly string[]; delivered: Set<string> }>;

async function notifyTeam(env: NodeJS.ProcessEnv, team: Readonly<{ id: string; name: string; managedDefaults: unknown; authenticationPolicy: unknown }>, lastDay: string): Promise<void> {
    // The Home can't tell which members' keys are one Project; only the App reads their names.
    const budgets = readStoredTeamPolicyDocument(team.managedDefaults).usageBudgets
        .flatMap(({ subject, monthlyUsd }) => subject.kind === 'project' ? [] : [{ subject, monthlyUsd }]);
    if (budgets.length === 0) return;
    const month = lastDay.slice(0, 7);
    const memberships = await db.teamMembership.findMany({ where: { teamId: team.id, ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE },
        select: { id: true, accountId: true, role: true, ...SHARING_SELECT, account: { select: ACCOUNT_DISPLAY_PROFILE_SELECT } } });
    const administrators = memberships.filter(({ role }) => role === TeamRole.owner || role === TeamRole.admin).map(({ accountId }) => accountId);
    const amounts = budgets.flatMap(budget => {
        const { subject } = budget;
        const member = subject.kind === 'member' ? memberships.find(({ accountId }) => accountId === subject.accountId) : undefined;
        if (subject.kind === 'member' && !member) return [];
        const recipients = member ? [member.accountId, ...administrators.filter(accountId => accountId !== member.accountId)] : administrators;
        if (recipients.length === 0) return [];
        const key = `team-usage-budget.notice.v1:${month}:${team.id}:${member?.id ?? 'team'}:${budget.monthlyUsd}`;
        return [{ ...budget, member, recipients, key }];
    });
    if (amounts.length === 0) return;
    const recorded = new Map((await db.simpleCache.findMany({
        where: { key: { in: amounts.map(({ key }) => key) } }, select: { key: true, value: true },
    })).map(({ key, value }) => [key, value]));
    const pending = amounts.flatMap(budget => {
        const value = recorded.get(budget.key);
        if (value === 'sent') return [];
        const delivered = new Set<string>(value === undefined ? [] : JSON.parse(value));
        const remaining = budget.recipients.filter(accountId => !delivered.has(accountId));
        return remaining.length ? [{ ...budget, delivered, remaining }] : [];
    });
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
    const facts = { teamId: team.id, teamName: team.name, month };
    // A notice can't ask for the Team's own sign-in. Without any sign-in the answer is the same for everybody.
    const { status } = await inReadSnapshot(tx => qualifyTeamAuthenticationInTx(tx, { env, team, accountId: memberships[0]!.accountId,
        verifiedCredentialEvidence: undefined, operationContext: { kind: 'present_user' } }));
    if (status !== 'satisfied') {
        const deliveries = new Map<string, BudgetDelivery[]>();
        for (const budget of over) {
            for (const accountId of budget.remaining) {
                const budgets = deliveries.get(accountId);
                if (budgets) budgets.push(budget);
                else deliveries.set(accountId, [budget]);
            }
        }
        for (const [accountId, budgets] of deliveries) {
            await notify(accountId, { ...facts, about: administrators.includes(accountId) ? 'team' : 'self' }, budgets);
        }
        return;
    }
    for (const budget of over) {
        const { monthlyUsd, member, incompleteHistory } = budget;
        const budgetFacts = { ...facts, monthlyUsd, ...(incompleteHistory ? { incompleteHistory: true as const } : {}) };
        const memberName = member && resolveAccountDisplayLabelV1(member.account);
        for (const accountId of budget.remaining) {
            const about = !member ? { about: 'team' as const }
                : accountId === member.accountId ? { about: 'self' as const }
                : { about: 'member' as const, ...(memberName ? { memberName } : {}) };
            await notify(accountId, { ...budgetFacts, ...about }, [budget]);
        }
    }
}

/** Record delivery in the same transaction as the notice, then carry it into the next recipient's write. */
async function notify(accountId: string, teamUsageBudget: TeamUsageBudgetNoticeV1, budgets: readonly BudgetDelivery[]): Promise<void> {
    try {
        const written = await inTx(async tx => {
            const artifact = await writeAccountNoticeInTx(tx, { accountId, title: title(teamUsageBudget), logModule, body: AccountNoticeArtifactBodyV1Schema.parse({
                v: 1, source: { kind: 'host', topic: 'team_usage_budget' }, type: 'update', resolved: false, teamUsageBudget }) });
            if (!artifact) return false;
            for (const { key, recipients, delivered } of budgets) {
                const next = new Set(delivered).add(accountId);
                await remember(tx, key, recipients.every(recipient => next.has(recipient)) ? 'sent' : JSON.stringify([...next]));
            }
            return true;
        }, { transactionClass: 'artifact-create' });
        if (written) for (const { delivered } of budgets) delivered.add(accountId);
    } catch (error) {
        warn({ module: logModule, error }, 'Inbox notice skipped');
    }
}

const remember = (tx: Tx, key: string, value: string) =>
    tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value }, select: { key: true } });

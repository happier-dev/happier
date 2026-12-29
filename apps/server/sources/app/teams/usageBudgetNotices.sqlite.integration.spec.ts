import { AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { TeamSharedUsageResponseV1Schema } from '@happier-dev/protocol/teams/teamUsageSharingV1';
import { readTeamUsageBudgetCostV1 } from '@happier-dev/protocol/teams/teamSharedUsageCostV1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { openArtifactStoredContentBytes } from '@/app/artifacts/artifactStoredContent';
import { finishUsageCountDiscovery, seedCountedUsageEvents } from '@/app/usage/counted/usageCount.testkit';
import { settleUsageCount } from '@/app/usage/counted/usageCount';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

import { registerTeamRoutes } from './registerTeamRoutes';
import { sendDueTeamUsageBudgetNotices } from './usageBudgetNotices';

const env = { HAPPIER_FEATURE_TEAMS__ENABLED: '1' };
const at = (day: string) => new Date(`${day}T05:00:00Z`);

describe('Team usage budget notices', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let app: ReturnType<typeof createAuthenticatedTestApp>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-team-usage-budget-notices-', initAuth: false, initEncrypt: true, env });
        await finishUsageCountDiscovery();
        app = createAuthenticatedTestApp();
        registerTeamRoutes(app);
        registerAccountUsageRoutes(app);
        await app.ready();
    }, 180_000);
    afterAll(async () => {
        await app?.close();
        await harness?.close();
    });

    const post = async (url: string, actor: string, payload: object) => {
        const response = await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': actor }, payload });
        expect(response.statusCode, response.body).toBe(200);
        return response;
    };
    const account = (username: string) => db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain',
        username: `${username}-${crypto.randomUUID().slice(0, 8)}`, name: username } });
    const spend = async (accountId: string, day: string, usd: number) => {
        await post('/v2/usage-events', accountId, {
            sessionId: (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } })).id,
            metadata: { usageAccounting: { path: 'runtime', status: 'unknown', asOfMs: at(day).getTime() } }, source: 'runtime', isCumulative: false,
            observedAt: at(day).getTime(), agentId: 'claude', modelId: 'claude-haiku-4-5', scope: 'turn_delta', turnId: crypto.randomUUID(),
            tokens: { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 2 },
            cost: { reportedUsd: usd, estimatedUsd: null, currency: 'USD' } });
        await settleUsageCount(accountId);
    };
    const noticesOf = async (accountId: string) => (await db.artifact.findMany({ where: { accountId }, orderBy: { createdAt: 'asc' } }))
        .map(row => AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(openArtifactStoredContentBytes({
            accountId, artifactId: row.id, field: 'header', mode: 'plain', content: row.header, dataEncryptionKey: row.dataEncryptionKey })!)));
    const aboutOf = async (accountId: string) => (await noticesOf(accountId)).map(({ teamUsageBudget }) => teamUsageBudget?.about).sort();
    /** Each test looks at a day of its own: one check covers the whole Home for that day. */
    async function crew(level = 'totals') {
        const [owner, admin, ada, ben] = [await account('Olive'), await account('Amir'), await account('Ada'), await account('Ben')];
        const { id: teamId } = await db.team.create({ data: { name: 'Orchard', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: admin.id, role: 'admin' },
            { accountId: ada.id, role: 'member' }, { accountId: ben.id, role: 'member' }] } } });
        await post('/v1/teams/usage/sharing/set', ada.id, { v: 1, teamId, level, includeOutside: false });
        const setBudgets = (...usageBudgets: object[]) => post('/v1/teams/policy/set', owner.id, { v: 1, teamId, usageBudgets });
        return { owner, admin, ada, ben, teamId, setBudgets };
    }
    const everybody = (team: Awaited<ReturnType<typeof crew>>) =>
        Promise.all([team.owner, team.admin, team.ada, team.ben].map(({ id }) => aboutOf(id)));

    it('tells owners and admins about the Team and a member, that member about their own, and nobody else', async () => {
        const team = await crew();
        await team.setBudgets({ subject: { kind: 'team' }, monthlyUsd: 40 }, { subject: { kind: 'member', accountId: team.ada.id }, monthlyUsd: 30 },
            { subject: { kind: 'member', accountId: team.ben.id }, monthlyUsd: 1 });
        await spend(team.ada.id, '2026-09-03', 50);
        // Ben shares nothing, so what he used is unknown to the Team.
        await spend(team.ben.id, '2026-09-03', 50);

        await sendDueTeamUsageBudgetNotices(env, at('2026-09-04'));
        expect(await everybody(team)).toEqual([['member', 'team'], ['member', 'team'], ['self'], []]);
        const [own] = await noticesOf(team.ada.id);
        expect(own).toMatchObject({ source: { kind: 'host', topic: 'team_usage_budget' }, type: 'update',
            // Usage reported live does not say whether older use is missing.
            title: 'You are over your budget in Orchard. Usage history is incomplete.',
            teamUsageBudget: { teamId: team.teamId, teamName: 'Orchard', about: 'self', month: '2026-09', monthlyUsd: 30 } });
        // A plain member learns their own amount and never the Team's.
        // The Team's id is random and may contain any digits.
        expect(JSON.stringify(own).replaceAll(team.teamId, '')).not.toContain('40');
        expect((await noticesOf(team.owner.id)).find(notice => notice.teamUsageBudget?.about === 'member')).toMatchObject({
            title: 'Ada is over their budget in Orchard. Usage history is incomplete.', teamUsageBudget: { memberName: 'Ada', monthlyUsd: 30 } });
    });

    it('says only that a budget is used up in a Team that asks for its own sign-in, once per person', async () => {
        const team = await crew();
        await team.setBudgets({ subject: { kind: 'team' }, monthlyUsd: 40 }, { subject: { kind: 'member', accountId: team.ada.id }, monthlyUsd: 30 });
        await spend(team.ada.id, '2026-10-03', 50);
        await db.team.update({ where: { id: team.teamId }, data: { authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] } } });

        await sendDueTeamUsageBudgetNotices(env, at('2026-10-04'));
        // `about` only says which page to open: owners and admins can't tell that it is a member's amount.
        expect(await everybody(team)).toEqual([['team'], ['team'], ['self'], []]);
        for (const { id } of [team.owner, team.admin, team.ada]) {
            const [notice] = await noticesOf(id);
            expect(notice?.title).toBe('A usage budget in Orchard is used up');
            expect(JSON.stringify(notice)).not.toMatch(/Ada|monthlyUsd|\b[34]0\b/);
        }
        await sendDueTeamUsageBudgetNotices(env, at('2026-10-05'));
        expect(await everybody(team)).toEqual([['team'], ['team'], ['self'], []]);
    });

    it.each([
        { restricted: false, retries: true, spendDay: '2026-03-03', first: '2026-03-04', retry: '2026-03-05', later: '2026-03-06' },
        { restricted: true, retries: true, spendDay: '2026-05-03', first: '2026-05-04', retry: '2026-05-05', later: '2026-05-06' },
        { restricted: true, retries: false, spendDay: '2026-02-28', first: '2026-03-01', retry: '2026-03-02', later: '2026-03-03' },
    ])(
        'handles an Inbox refusal on $first (restricted: $restricted, retries: $retries)',
        async ({ restricted, retries, spendDay, first, retry, later }) => {
            const team = await crew();
            await team.setBudgets({ subject: { kind: 'team' }, monthlyUsd: 40 },
                { subject: { kind: 'member', accountId: team.ada.id }, monthlyUsd: 30 });
            await spend(team.ada.id, spendDay, 50);
            if (restricted) await db.team.update({ where: { id: team.teamId }, data: {
                authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] },
            } });
            // A synthetic E2EE Account that has yet to supply its recipient binding.
            await db.account.update({ where: { id: team.admin.id }, data: { encryptionMode: 'e2ee' } });
            await sendDueTeamUsageBudgetNotices(env, at(first));
            const adminNotices = restricted ? ['team'] : ['member', 'team'];
            expect(await everybody(team)).toEqual([adminNotices, [], ['self'], []]);

            await db.account.update({ where: { id: team.admin.id }, data: { encryptionMode: 'plain' } });
            await sendDueTeamUsageBudgetNotices(env, at(first));
            expect(await aboutOf(team.admin.id)).toEqual([]);
            for (const day of [retry, later]) {
                await sendDueTeamUsageBudgetNotices(env, at(day));
                expect(await everybody(team)).toEqual([adminNotices, retries ? adminNotices : [], ['self'], []]);
            }
            if (restricted && retries) {
                const [notice] = await noticesOf(team.admin.id);
                expect(notice?.title).toBe('A usage budget in Orchard is used up');
                expect(notice?.teamUsageBudget).not.toHaveProperty('monthlyUsd');
                expect(notice?.teamUsageBudget).not.toHaveProperty('memberName');
            }
        },
    );

    it('tells once per amount and month, and again for a changed amount or the next month', async () => {
        const team = await crew();
        await team.setBudgets({ subject: { kind: 'team' }, monthlyUsd: 40 });
        await spend(team.ada.id, '2026-07-30', 50);
        await sendDueTeamUsageBudgetNotices(env, at('2026-07-31'));
        await sendDueTeamUsageBudgetNotices(env, at('2026-07-31'));
        // The last day of a month counts once the next one began.
        await sendDueTeamUsageBudgetNotices(env, at('2026-08-01'));
        expect(await aboutOf(team.owner.id)).toEqual(['team']);

        await spend(team.ada.id, '2026-08-01', 45);
        await sendDueTeamUsageBudgetNotices(env, at('2026-08-02'));
        expect((await noticesOf(team.owner.id)).map(notice => notice.teamUsageBudget?.month)).toEqual(['2026-07', '2026-08']);
        await team.setBudgets({ subject: { kind: 'team' }, monthlyUsd: 44 });
        await sendDueTeamUsageBudgetNotices(env, at('2026-08-03'));
        expect((await noticesOf(team.owner.id)).map(notice => notice.teamUsageBudget?.monthlyUsd)).toEqual([40, 40, 44]);
    });

    it('retries a failed Team the same day without repeating another Team’s last-day notice', async () => {
        const [checked, failed] = [await crew(), await crew()];
        for (const team of [checked, failed]) {
            await team.setBudgets({ subject: { kind: 'team' }, monthlyUsd: 40 });
            await spend(team.ada.id, '2026-06-30', 50);
        }
        const stop = observePrismaRequests(db, { before(request) {
            if (request.model === 'TeamMembership' && request.action === 'findMany' && JSON.stringify(request.args).includes(failed.teamId)) {
                throw new Error('Membership read failed for one Team');
            }
        } });
        try {
            await sendDueTeamUsageBudgetNotices(env, at('2026-07-01'));
        } finally {
            stop();
        }
        expect(await aboutOf(checked.owner.id)).toEqual(['team']);
        expect(await aboutOf(failed.owner.id)).toEqual([]);
        await sendDueTeamUsageBudgetNotices(env, at('2026-07-01'));
        await sendDueTeamUsageBudgetNotices(env, at('2026-07-01'));
        for (const team of [checked, failed]) {
            expect((await noticesOf(team.owner.id)).map(({ teamUsageBudget }) => teamUsageBudget?.month)).toEqual(['2026-06']);
        }
    });

    it('adds an incomplete history warning for partial cost and still notifies for an at-least cost', async () => {
        const [partial, lowerBound] = [await crew(), await crew()];
        const subject = { kind: 'team' } as const;
        const day = '2026-04-04';
        for (const team of [partial, lowerBound]) await team.setBudgets({ subject, monthlyUsd: 40 });
        for (const team of [partial, lowerBound]) {
            await post('/v1/teams/usage/sharing/set', team.ada.id, { v: 1, teamId: team.teamId, level: 'totals', includeOutside: true });
        }
        const checkpoint = (accountId: string, nativeSessionKey: string, date: string, usd: number, historyComplete: boolean) => ({
            accountId, observedAt: at(date),
            source: 'native', agentId: 'codex', modelId: 'gpt-5.4-mini', isCumulative: true, scope: 'session_cumulative',
            inputTokens: usd * 100, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: usd * 100,
            reportedCostUsd: usd, costSource: 'provider_reported',
            metadata: { usageAccounting: { path: 'native', nativeSessionKey, status: 'available', historyComplete } },
        });
        await seedCountedUsageEvents({ data: [
            checkpoint(partial.ada.id, 'a'.repeat(64), '2026-04-03', 50, true),
            checkpoint(partial.ada.id, 'a'.repeat(64), day, 10, true),
            checkpoint(lowerBound.ada.id, 'b'.repeat(64), day, 50, false),
        ] });
        await settleUsageCount(partial.ada.id);
        await settleUsageCount(lowerBound.ada.id);
        for (const [team, bound] of [[partial, 'partial'], [lowerBound, 'at_least']] as const) {
            const response = await post('/v1/teams/usage/shared', team.owner.id, { v: 1, teamId: team.teamId, firstDay: '2026-04-01', lastDay: day });
            const { members } = TeamSharedUsageResponseV1Schema.parse(response.json());
            expect(readTeamUsageBudgetCostV1(subject, members), JSON.stringify(members.find(member => member.accountId === team.ada.id)?.usage?.coverage))
                .toMatchObject({ bound, value: expect.any(Number) });
        }
        await sendDueTeamUsageBudgetNotices(env, at('2026-04-05'));
        const [partialNotice] = await noticesOf(partial.owner.id);
        expect(partialNotice?.title).toMatch(/history is incomplete/i);
        expect(partialNotice?.teamUsageBudget).toHaveProperty('incompleteHistory', true);
        const [lowerBoundNotice] = await noticesOf(lowerBound.owner.id);
        expect(lowerBoundNotice?.teamUsageBudget).toMatchObject({ about: 'team', monthlyUsd: 40 });
        expect(lowerBoundNotice?.teamUsageBudget).not.toHaveProperty('incompleteHistory');
    });

    it('stays silent for today, a reached but not passed amount, a Project, a withdrawn choice, a person who left and an archived Team', async () => {
        const [reached, project, withdrawn, left, archived] = [await crew(), await crew('projects'), await crew(), await crew(), await crew()];
        const all = [reached, project, withdrawn, left, archived];
        for (const team of all) await spend(team.ada.id, '2026-05-03', 50);
        await spend(reached.ada.id, '2026-05-04', 50);
        await reached.setBudgets({ subject: { kind: 'team' }, monthlyUsd: 50 });
        await project.setBudgets({ subject: { kind: 'project', keys: [{ accountId: project.ada.id, key: 'unknown' }] }, monthlyUsd: 1 });
        for (const team of [withdrawn, left, archived]) {
            await team.setBudgets({ subject: { kind: 'team' }, monthlyUsd: 1 }, { subject: { kind: 'member', accountId: team.ada.id }, monthlyUsd: 1 });
        }
        await post('/v1/teams/usage/sharing/set', withdrawn.ada.id, { v: 1, teamId: withdrawn.teamId, level: 'none', includeOutside: false });
        await db.teamMembership.deleteMany({ where: { teamId: left.teamId, accountId: left.ada.id } });
        await db.team.update({ where: { id: archived.teamId }, data: { archivedAt: new Date() } });

        await sendDueTeamUsageBudgetNotices(env, at('2026-05-04'));
        for (const team of all) expect(await everybody(team)).toEqual([[], [], [], []]);
    });
});

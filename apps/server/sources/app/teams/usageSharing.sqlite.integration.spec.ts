import { TeamSharedUsageResponseV1Schema, type TeamSharedUsageMemberV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';
import { UsageAnalyticsQueryBatchResponseSchema, readUsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db, getDbProviderFromEnv } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

import { registerTeamRoutes } from './registerTeamRoutes';
import { registerTeamMemberRoutes } from './memberships/registerTeamMemberRoutes';

const DAY = 86_400_000;
const START = Date.UTC(2026, 10, 2);
/** The same three UTC days, as a Team names them and as the member's own page does. */
const days = { firstDay: '2026-11-02', lastDay: '2026-11-04' };
const range = { dateRange: { startMs: START, endMs: START + 3 * DAY }, timeZoneOffsetMinutes: 0 };
/** What the CLI adds to each event of a Session; without it a record is no proof of use in Happier. */
const inHappier = { metadata: { usageAccounting: { path: 'runtime', status: 'unknown', asOfMs: START } } };

describe('Team usage sharing', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let app: ReturnType<typeof createAuthenticatedTestApp>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-team-usage-sharing-', initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' } });
        app = createAuthenticatedTestApp();
        registerTeamRoutes(app);
        registerTeamMemberRoutes(app);
        registerAccountUsageRoutes(app);
        await app.ready();
    }, 180_000);
    afterAll(async () => {
        await app?.close();
        await harness?.close();
    });

    const account = (homeRole: 'member' | 'admin' = 'member') =>
        db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain', homeRole } });
    const post = (url: string, actor: string, payload: object) =>
        app.inject({ method: 'POST', url, headers: { 'x-test-user-id': actor }, payload });
    const team = (members: Readonly<Record<string, 'owner' | 'admin' | 'member' | 'guest'>>) => db.team.create({ data: { name: 'Usage',
        memberships: { create: Object.entries(members).map(([accountId, role]) => ({ accountId, role })) } } });
    const share = (actor: string, teamId: string, level = 'totals', includeOutside = false) =>
        post('/v1/teams/usage/sharing/set', actor, { v: 1, teamId, level, includeOutside });
    const readShared = async (actor: string, teamId: string, period: typeof days & { accountId?: string } = days) => {
        const response = await post('/v1/teams/usage/shared', actor, { v: 1, teamId, ...period });
        expect(response.statusCode, response.body).toBe(200);
        return { text: response.body, members: new Map(TeamSharedUsageResponseV1Schema.parse(response.json()).members
            .map((member): [string, TeamSharedUsageMemberV1] => [member.accountId, member])) };
    };
    /** What the member's own usage page receives for the same days. */
    const readOwnPage = async (accountId: string, execution?: 'happier') => {
        const response = await post('/v2/usage/query-batch', accountId, { contributionQueries: [], queries: [{ ...range,
            granularity: 'day', breakdowns: ['agent'], ...(execution ? { filters: { execution } } : {}) }] });
        expect(response.statusCode, response.body).toBe(200);
        const result = UsageAnalyticsQueryBatchResponseSchema.parse(response.json()).results[0];
        if (!result || !('value' in result)) throw new Error('Expected the member\'s own usage');
        return result.value;
    };

    /** Two days in Happier with everything that must stay private, and one import from outside Happier. */
    async function recordUsage(accountId: string) {
        const machine = await db.machine.create({ data: { id: `private-machine-${crypto.randomUUID()}`, accountId, metadata: '{}' } });
        const session = await db.session.create({ data: { accountId, tag: 'private-title', encryptionMode: 'plain',
            metadata: JSON.stringify({ path: '/private/path', title: 'private-title' }) } });
        const cost = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
        const runtime = { ...inHappier, sessionId: session.id, source: 'runtime', isCumulative: false, projectKey: '/private/project',
            workspaceId: 'private-workspace', machineId: machine.id };
        const events = [
            { ...runtime, observedAt: START + 1000, agentId: 'codex', modelId: 'gpt-5.4', scope: 'turn_delta', turnId: 'private-turn-1',
                tokens: { input: 1000, output: 100, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1100 }, cost,
                context: { usedTokens: 77_777, windowTokens: 200_000 } },
            { ...runtime, observedAt: START + DAY, agentId: 'claude', modelId: 'claude-haiku-4-5', scope: 'turn_delta', turnId: 'private-turn-2',
                tokens: { input: 2000, output: 200, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 2200 }, cost: { ...cost, reportedUsd: 0.5 } },
            { source: 'codex-native', isCumulative: false, observedAt: START + 2 * DAY, agentId: 'codex', scope: 'turn_delta',
                externalKey: 'private-import', modelId: 'gpt-5.4', cost,
                subject: { kind: 'native', machineId: machine.id, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                    sourceRootKey: 'private-root', nativeSessionKey: 'private-thread' },
                tokens: { input: 40_000, output: 4000, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 44_000 } },
        ];
        for (const event of events) {
            const response = await post('/v2/usage-events', accountId, event);
            expect(response.statusCode, response.body).toBe(200);
        }
        return { privateIds: [session.id, machine.id, ...(await db.usageEvent.findMany({ where: { accountId } })).map(row => row.id)] };
    }

    it('shows nothing of a member who never chose, and nothing anymore after they withdraw', async () => {
        const [owner, silent, sharing] = [await account(), await account(), await account()];
        const { id: teamId } = await team({ [owner.id]: 'owner', [silent.id]: 'member', [sharing.id]: 'member' });
        await recordUsage(silent.id);
        await recordUsage(sharing.id);
        expect((await post('/v1/teams/usage/sharing', silent.id, { v: 1, teamId })).json()).toEqual({ level: 'none', includeOutside: false });
        expect((await readShared(owner.id, teamId)).members.get(silent.id)).toEqual(
            { accountId: silent.id, sharing: { level: 'none', includeOutside: false }, usage: null });

        expect((await share(sharing.id, teamId)).json()).toEqual({ level: 'totals', includeOutside: false });
        const shown = await readShared(owner.id, teamId);
        expect(shown.members.get(sharing.id)?.usage?.totals.tokens.total).toBe(3300);
        expect(shown.members.get(silent.id)?.usage).toBeNull();
        expect(shown.members.size).toBe(3);

        expect((await share(sharing.id, teamId, 'none')).statusCode).toBe(200);
        const after = await readShared(owner.id, teamId);
        expect([...after.members.values()].map(member => member.usage)).toEqual([null, null, null]);
        expect(after.text).not.toMatch(/tokens|cost|3300/);
    });

    it('lists one member\'s Sessions without their context', async () => {
        const [owner, sharing] = [await account(), await account()];
        const { id: teamId } = await team({ [owner.id]: 'owner', [sharing.id]: 'member' });
        await recordUsage(sharing.id);
        expect((await share(sharing.id, teamId, 'sessions')).statusCode).toBe(200);

        const shown = await readShared(owner.id, teamId, { ...days, accountId: sharing.id });

        expect(shown.members.get(sharing.id)?.usage?.sessions).toEqual([expect.objectContaining({
            tokens: expect.objectContaining({ total: 3300 }) })]);
        expect(shown.text).not.toMatch(/latestContext|"context"|77777/);
    });

    it('reads the sharing member across portions with the same unknown cost as their own page', async () => {
        const [owner, silent, sharing] = [await account(), await account(), await account()];
        const { id: teamId } = await team({ [owner.id]: 'owner', [silent.id]: 'member', [sharing.id]: 'member' });
        const count = 1_003;
        const createSession = (accountId: string) => db.session.create({ data: {
            accountId, tag: 'usage portion fixture', encryptionMode: 'plain', metadata: '{}',
        } });
        const [sharedSession, privateSession] = await Promise.all([createSession(sharing.id), createSession(silent.id)]);
        const row = (accountId: string, sessionId: string, index: number, totalTokens: number) => ({
            ...inHappier, accountId, sessionId, observedAt: new Date(START + index), source: 'runtime',
            agentId: 'claude', scope: 'turn_delta', turnId: `turn-${index}`, modelId: 'fixture-with-no-published-price', totalTokens,
        });
        await db.usageEvent.createMany({ data: [
            ...Array.from({ length: count }, (_, index) => row(sharing.id, sharedSession.id, index, 7)),
            row(silent.id, privateSession.id, 0, 19),
        ] });
        expect((await share(sharing.id, teamId)).statusCode).toBe(200);
        const accountScopes: string[] = [];
        const stop = observePrismaRequests(db, { before(request) {
            if (request.model === 'UsageEvent' && request.action === 'findMany') accountScopes.push(JSON.stringify(request.args));
        } });
        const shared = await readShared(owner.id, teamId).finally(stop);
        const usage = shared.members.get(sharing.id)?.usage;
        expect(shared.members.get(silent.id)?.usage).toBeNull();
        expect(accountScopes.length).toBeGreaterThan(1);
        for (const scope of accountScopes) {
            expect(scope).toContain(sharing.id);
            expect(scope).not.toContain(silent.id);
        }
        expect(usage?.totals).toMatchObject({ eventCount: count, tokens: { total: count * 7 } });
        expect(usage?.totals.cost.effectiveUsd ?? null).toBeNull();
        const own = await readOwnPage(sharing.id, 'happier');
        expect(own.totals).toMatchObject(usage!.totals);
        expect(own.series).toMatchObject(usage!.days);
    });

    it('projects both finished Agent weeks for members who share their usage', async () => {
        const [owner, projects, totals] = [await account(), await account(), await account()];
        const { id: teamId } = await team({ [owner.id]: 'owner', [projects.id]: 'member', [totals.id]: 'member' });
        const today = START + 15 * DAY;
        const day = (offset: number) => new Date(today + offset * DAY).toISOString().slice(0, 10);
        for (const { id: accountId } of [projects, totals]) {
            const { id: sessionId } = await db.session.create({ data: { accountId, tag: 'Agent week', encryptionMode: 'plain', metadata: '{}' } });
            await db.usageEvent.createMany({ data: [
                [-15, 'codex', 500], [-14, 'codex', 10], [-8, 'claude', 20],
                [-7, 'codex', 30], [-1, 'claude', 40], [0, 'codex', 900],
            ].map(([offset, agentId, totalTokens], index) => ({
                ...inHappier, accountId, sessionId, observedAt: new Date(today + Number(offset) * DAY), source: 'runtime',
                agentId: String(agentId), scope: 'turn_delta', turnId: `agent-week-${index}`, totalTokens: Number(totalTokens),
            })) });
            expect((await share(accountId, teamId)).statusCode).toBe(200);
        }
        vi.useFakeTimers({ toFake: ['Date'], now: today });
        try {
            const measure = async (length: number, accountId?: string, lastDay = day(-1)) => {
                let eventReads = 0;
                let eventRows = 0;
                const stop = observePrismaRequests(db, { after(request, result) {
                    if (request.model !== 'UsageEvent' || request.action !== 'findMany') return;
                    eventReads += 1;
                    if (Array.isArray(result)) eventRows += result.length;
                } });
                const response = await post('/v1/teams/usage/shared', owner.id,
                    { v: 1, teamId, firstDay: day(-length), lastDay, ...(accountId ? { accountId } : {}) }).finally(stop);
                expect(response.statusCode, response.body).toBe(200);
                const body = TeamSharedUsageResponseV1Schema.parse(response.json());
                return { members: new Map(body.members.map(({ accountId, usage }) => [accountId, usage])), eventReads, eventRows };
            };
            expect((await share(projects.id, teamId, 'projects')).statusCode).toBe(200);
            const baselineLong = [await measure(30, projects.id), await measure(30, totals.id)];
            const baselineWeek = [await measure(7, projects.id), await measure(7, totals.id)];
            const long = await measure(30);
            const week = await measure(7);
            const clampedWeek = await measure(7, undefined, day(0));
            const agent = (key: string, total: number) => expect.objectContaining({ key, tokens: expect.objectContaining({ total }) });
            const agentWeeks = { current: { agents: expect.arrayContaining([agent('codex', 30), agent('claude', 40)]) },
                previous: { agents: expect.arrayContaining([agent('codex', 10), agent('claude', 20)]) } };
            for (const { id } of [projects, totals]) {
                expect(week.members.get(id)).toMatchObject({ totals: { tokens: { total: 70 } }, agentWeeks });
                expect(clampedWeek.members.get(id)).toEqual(week.members.get(id));
                expect(long.members.get(id)).toMatchObject({ totals: { tokens: { total: 600 } }, agentWeeks });
                const weeks = week.members.get(id)?.agentWeeks;
                expect([weeks?.current.agents.length, weeks?.previous.agents.length]).toEqual([2, 2]);
            }
            // These weeks share a Session. Each shorter projection already reads its earlier accounting evidence.
            expect(long.eventReads).toBe(baselineLong.reduce((sum, read) => sum + read.eventReads, 0));
            expect(long.eventRows).toBe(baselineLong.reduce((sum, read) => sum + read.eventRows, 0));
            expect(week.eventReads).toBe(baselineWeek.reduce((sum, read) => sum + read.eventReads, 0));
            expect(week.eventRows).toBe(baselineWeek.reduce((sum, read) => sum + read.eventRows, 0));
            expect(clampedWeek.eventReads).toBe(week.eventReads);
            expect(clampedWeek.eventRows).toBe(week.eventRows);
            expect((await measure(30, projects.id)).members.get(projects.id)).not.toHaveProperty('agentWeeks');
            expect((await share(projects.id, teamId, 'none')).statusCode).toBe(200);
            expect((await measure(30)).members.get(projects.id)).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('tells owners and admins every budget of the people still in the Team, and a member only their own', async () => {
        const [owner, member, left] = [await account(), await account(), await account()];
        const { id: teamId } = await team({ [owner.id]: 'owner', [member.id]: 'member', [left.id]: 'member' });
        expect((await post('/v1/teams/usage/shared', owner.id, { v: 1, teamId, ...days })).json()).toMatchObject({ budgets: [] });
        const amount = (subject: object, monthlyUsd: number) => ({ subject, monthlyUsd });
        const forMember = (accountId: string, monthlyUsd: number) => amount({ kind: 'member', accountId }, monthlyUsd);
        const forTeam = amount({ kind: 'team' }, 3000);
        const usageBudgets = [forTeam, forMember(member.id, 700), forMember(left.id, 200)];
        expect((await post('/v1/teams/policy/set', owner.id, { v: 1, teamId, usageBudgets })).statusCode).toBe(200);
        await db.teamMembership.deleteMany({ where: { teamId, accountId: left.id } });

        expect((await post('/v1/teams/usage/shared', owner.id, { v: 1, teamId, ...days })).json().budgets).toEqual([forTeam, forMember(member.id, 700)]);
        expect((await post('/v1/teams/usage/sharing', member.id, { v: 1, teamId })).json()).toEqual(
            { level: 'none', includeOutside: false, monthlyBudgetUsd: 700 });
        expect((await post('/v1/teams/usage/shared', member.id, { v: 1, teamId, ...days })).statusCode).toBe(403);
    });

    it('answers the numbers of the member\'s own page and names no Session, computer, project or record', async () => {
        const [owner, member] = [await account(), await account()];
        const { id: teamId } = await team({ [owner.id]: 'owner', [member.id]: 'member' });
        const { privateIds } = await recordUsage(member.id);
        for (const includeOutside of [false, true]) {
            await share(member.id, teamId, 'totals', includeOutside);
            const { text, members } = await readShared(owner.id, teamId);
            const usage = members.get(member.id)!.usage!;
            const own = await readOwnPage(member.id, includeOutside ? undefined : 'happier');
            expect(usage.totals.tokens.total).toBe(includeOutside ? 47_300 : 3300);
            expect(own.totals).toMatchObject(usage.totals);
            expect(own.series).toMatchObject(usage.days);
            expect(own.breakdowns?.agent).toMatchObject(usage.agents);
            expect(usage.days).toHaveLength(own.series!.length);
            expect(usage.agents.map(agent => agent.key).sort()).toEqual(['claude', 'codex']);
            expect(usage.totals.cost.effectiveUsd).toBeGreaterThan(0.5);
            // An import that was not read to its end stays "at least", as on the member's own page.
            expect(own.coverage).toMatchObject(usage.coverage);
            expect(readUsageCoverageTotalBound(usage.coverage, 'tokens')).toBe(readUsageCoverageTotalBound(own.coverage, 'tokens'));
            if (includeOutside) expect(usage.coverage.reasons).toContain('incomplete_history');
            for (const id of [...privateIds, 'private', '77777', 'codex-native']) expect(text).not.toContain(id);
        }
    });

    it('answers whole UTC days, so two turns of one day stay one number', async () => {
        const [owner, member] = [await account(), await account()];
        const { id: teamId } = await team({ [owner.id]: 'owner', [member.id]: 'member' });
        await share(member.id, teamId);
        // The first and the last moment of one day, and the first of the next.
        for (const [index, observedAt] of [START, START + DAY - 1, START + DAY].entries()) {
            const response = await post('/v2/usage-events', member.id, { ...inHappier, source: 'runtime', isCumulative: false, observedAt, agentId: 'codex',
                modelId: 'gpt-5.4', scope: 'turn_delta', turnId: `turn-${index}`, sessionId: (await db.session.create({ data: {
                    accountId: member.id, tag: `turn-${index}`, encryptionMode: 'plain', metadata: '{}' } })).id,
                tokens: { input: 10 ** index, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 10 ** index },
                cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD' } });
            expect(response.statusCode, response.body).toBe(200);
        }
        const oneDay = (day: string) => readShared(owner.id, teamId, { firstDay: day, lastDay: day })
            .then(({ members }) => members.get(member.id)!.usage!);
        expect((await oneDay('2026-11-02')).days.map(day => day.tokens.total)).toEqual([11]);
        expect((await oneDay('2026-11-03')).totals.tokens.total).toBe(100);
        for (const finer of [range, { ...days, timeZoneOffsetMinutes: 1 }, { ...days, firstDay: '2026-11-02T10:00:00Z' }]) {
            const refused = await post('/v1/teams/usage/shared', owner.id, { v: 1, teamId, ...finer });
            expect([refused.statusCode, refused.json().error]).toEqual([400, 'invalid_team_input']);
        }
    });

    it('counts a day only once it is over, so today\'s single turns do not show', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: START + 2 * DAY + DAY / 2 });
        try {
            const [owner, member] = [await account(), await account()];
            const { id: teamId } = await team({ [owner.id]: 'owner', [member.id]: 'member' });
            await share(member.id, teamId, 'totals', true);
            const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: member.id, metadata: '{}' } });
            const record = async (observedAt: number, total: number) => {
                const response = await post('/v2/usage-events', member.id, { source: 'codex-native', isCumulative: false, observedAt,
                    agentId: 'codex', modelId: 'gpt-5.4', scope: 'turn_delta', externalKey: `import-${total}`,
                    subject: { kind: 'native', machineId: machine.id, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                        sourceRootKey: 'root', nativeSessionKey: `thread-${total}` },
                    tokens: { input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total },
                    cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD' } });
                expect(response.statusCode, response.body).toBe(200);
            };
            const today = { firstDay: days.lastDay, lastDay: days.lastDay };
            const periods = [days, today, { firstDay: days.lastDay, lastDay: '2027-01-31' }];
            const readAll = () => Promise.all(periods.map(async period =>
                (await readShared(owner.id, teamId, period)).members.get(member.id)!.usage!));

            const before = await readAll();
            // The first moment of today, and half a day later.
            await record(START + 2 * DAY, 10);
            await record(START + 2 * DAY + DAY / 2, 1);
            expect(await readAll()).toEqual(before);
            expect(before.map(usage => [usage.totals.tokens.total, usage.agents])).toEqual(periods.map(() => [0, []]));
            vi.setSystemTime(START + 3 * DAY - 1);
            expect(await readAll()).toEqual(before);

            vi.setSystemTime(START + 3 * DAY);
            for (const usage of await readAll()) {
                expect(usage.totals.tokens.total).toBe(11);
                expect(usage.days.map(day => day.tokens.total)).toEqual([11]);
                expect(usage.agents.map(agent => [agent.key, agent.tokens.total])).toEqual([['codex', 11]]);
                expect(usage.coverage.reasons).toContain('incomplete_history');
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('uses the same finished-day cutoff for every member when midnight passes during the read', async () => {
        const [owner, first, second] = [await account(), await account(), await account()];
        const { id: teamId } = await team({ [owner.id]: 'owner', [first.id]: 'member', [second.id]: 'member' });
        for (const member of [first, second]) {
            await recordUsage(member.id);
            expect((await share(member.id, teamId)).statusCode).toBe(200);
        }
        vi.useFakeTimers({ toFake: ['Date'], now: START + 2 * DAY - 1 });
        const stop = observePrismaRequests(db, { after(request) {
            if (request.model === 'UsageEvent' && request.action === 'findMany') vi.setSystemTime(START + 2 * DAY);
        } });
        try {
            const { members } = await readShared(owner.id, teamId);
            expect(Date.now()).toBe(START + 2 * DAY);
            expect([first, second].map(({ id }) => members.get(id)?.usage?.totals.tokens.total)).toEqual([1100, 1100]);
        } finally {
            stop();
            vi.useRealTimers();
        }
    });

    it('is read by this Team\'s owners and admins only', async () => {
        const [owner, admin, member, guest, other, homeAdmin] = [await account(), await account(), await account(),
            await account(), await account(), await account('admin')];
        const { id: teamId } = await team({ [owner.id]: 'owner', [admin.id]: 'admin', [member.id]: 'member', [guest.id]: 'guest' });
        await team({ [other.id]: 'owner' });
        const read = async (actor: string) => {
            const response = await post('/v1/teams/usage/shared', actor, { v: 1, teamId, ...days });
            return [response.statusCode, response.json().error];
        };
        expect(await read(admin.id)).toEqual([200, undefined]);
        expect(await read(member.id)).toEqual([403, 'team_forbidden']);
        expect(await read(guest.id)).toEqual([403, 'team_forbidden']);
        expect(await read(homeAdmin.id)).toEqual([403, 'team_forbidden']);
        expect(await read(other.id)).toEqual([404, 'team_not_found']);
        // The summary stays readable to repair a damaged sign-in rule; people's usage does not.
        await db.team.update({ where: { id: teamId }, data: { authenticationPolicy: { v: 99 } } });
        expect((await post('/v1/teams/get', owner.id, { v: 1, teamId })).statusCode).toBe(200);
        expect(await read(owner.id)).toEqual([503, 'team_authentication_unavailable']);
        await db.team.update({ where: { id: teamId }, data: { archivedAt: new Date() } });
        expect(await read(owner.id)).toEqual([403, 'team_forbidden']);
    });

    it('is chosen by the member alone, for one Team, also while they are suspended or the Team is archived', async () => {
        const [owner, member, outsider] = [await account(), await account(), await account()];
        const { id: teamId } = await team({ [owner.id]: 'owner', [member.id]: 'member' });
        const { id: otherTeamId } = await team({ [owner.id]: 'owner', [member.id]: 'member' });
        await recordUsage(member.id);

        const named = await post('/v1/teams/usage/sharing/set', owner.id, { v: 1, teamId, level: 'totals', includeOutside: false, accountId: member.id });
        expect([named.statusCode, named.json().error]).toEqual([400, 'invalid_team_input']);
        expect((await share(outsider.id, teamId)).json()).toEqual({ error: 'team_not_found' });
        // The owner's own choice is the owner's only.
        await share(owner.id, teamId);
        expect((await readShared(owner.id, teamId)).members.get(member.id)?.usage).toBeNull();

        await share(member.id, teamId);
        expect((await readShared(owner.id, teamId)).members.get(member.id)?.usage).not.toBeNull();
        expect((await readShared(owner.id, otherTeamId)).members.get(member.id)?.usage).toBeNull();

        const { id: membershipId } = await db.teamMembership.findUniqueOrThrow({ where: { teamId_accountId: { teamId, accountId: member.id } } });
        const changeMembership = async (operation: 'suspend' | 'reactivate' | 'remove') => {
            const response = await post(`/v1/teams/members/${operation}`, owner.id, { v: 1, teamId, membershipId });
            expect(response.statusCode, response.body).toBe(200);
        };
        await changeMembership('suspend');
        expect((await readShared(owner.id, teamId)).members.has(member.id)).toBe(false);
        // The choice stays the member's; what a Team may read of them doesn't change with it.
        const choose = async (id: string) => {
            for (const [level, includeOutside] of [['none', false], ['totals', true]] as const) {
                expect((await share(member.id, id, level, includeOutside)).json()).toEqual({ level, includeOutside });
            }
        };
        await choose(teamId);
        expect((await readShared(owner.id, teamId)).members.has(member.id)).toBe(false);
        await changeMembership('reactivate');
        expect((await readShared(owner.id, teamId)).members.get(member.id)).toMatchObject({
            sharing: { level: 'totals', includeOutside: true }, usage: { totals: { tokens: { total: 47_300 } } },
        });
        await changeMembership('remove');
        expect((await readShared(owner.id, teamId)).members.has(member.id)).toBe(false);
        const rejoined = await post('/v1/teams/members/add', owner.id, {
            v: 1, teamId, accountId: member.id, role: 'member', historyAccess: 'from_membership',
        });
        expect(rejoined.statusCode, rejoined.body).toBe(200);
        expect((await post('/v1/teams/usage/sharing', member.id, { v: 1, teamId })).json()).toEqual({ level: 'none', includeOutside: false });
        expect((await readShared(owner.id, teamId)).members.get(member.id)).toEqual({
            accountId: member.id, sharing: { level: 'none', includeOutside: false }, usage: null,
        });
        await db.team.update({ where: { id: otherTeamId }, data: { archivedAt: new Date() } });
        await choose(otherTeamId);
        expect((await post('/v1/teams/usage/shared', owner.id, { v: 1, teamId: otherTeamId, ...days })).json()).toEqual({ error: 'team_forbidden' });
    });

    // Only SQLite can hold a text in a number column.
    it.runIf(getDbProviderFromEnv(process.env, 'sqlite') === 'sqlite')('shows the others when one member\'s usage can\'t be read, and says that something is missing', async () => {
        const [owner, readable, broken] = [await account(), await account(), await account()];
        const { id: teamId } = await team({ [owner.id]: 'owner', [readable.id]: 'member', [broken.id]: 'member' });
        for (const member of [readable, broken]) {
            await recordUsage(member.id);
            await share(member.id, teamId);
        }
        // A damaged row: the database refuses this member's read.
        await db.$executeRaw`UPDATE "UsageEvent" SET "inputTokens" = 'private-damage' WHERE "accountId" = ${broken.id}`;

        const { text, members } = await readShared(owner.id, teamId);
        expect(members.get(readable.id)?.usage?.totals.tokens.total).toBe(3300);
        expect(members.get(broken.id)).toMatchObject({ sharing: { level: 'totals' },
            usage: { totals: { eventCount: 0, tokens: { total: null } }, days: [], agents: [], coverage: { status: 'unknown' } } });
        expect(text).not.toContain('private-damage');
    });
});

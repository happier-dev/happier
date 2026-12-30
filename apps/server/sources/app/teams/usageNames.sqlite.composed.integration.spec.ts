import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, PrivateLabelRecipientCensusResponseV1Schema } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import type { PrivateLabelReadV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { TeamLabelEnvelopeWorkV1Schema } from '@happier-dev/protocol/teams';
import { TEAM_SHARED_USAGE_NAMES_PATH_V1, TEAM_USAGE_NAMES_PATH_V1, TeamSharedUsageNamesV1Schema, TeamUsageNamesV1Schema, TeamUsageProjectNamesV1Schema,
    TeamUsageSessionTitlesV1Schema, teamUsageNamesBindingV1, type TeamUsageNameListV1 } from '@happier-dev/protocol/teams/teamUsageNamesV1';
import { TeamSharedUsageResponseV1Schema, type TeamUsageSharingLevelV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';
import * as usageCost from '@happier-dev/protocol/usage/usageCost';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { registerPrivateLabelRecipientCensusRoute } from '@/app/api/routes/account/registerPrivateLabelRecipientCensusRoute';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { settleUsageCount } from '@/app/usage/counted/usageCount';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { plainPrivateLabel, sealE2eePrivateLabelForCensus } from '@/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { openCliPrivateLabelForAccount } from '../../../../cli/src/api/privateLabels';

import { registerTeamGroupRoutes } from './groups/registerTeamGroupRoutes';
import { hasTeamLabelEnvelopeRepairCandidatesInTx } from './labelEnvelopes';
import { registerTeamRoutes } from './registerTeamRoutes';

const DAY = 86_400_000;
const START = Date.UTC(2026, 10, 2);
const days = { firstDay: '2026-11-02', lastDay: '2026-11-04' };
const REPOSITORY = { kind: 'github', deployment: 'https://github.com', repository: 'quiet-harbor/lantern' } as const;

/** One person: an encrypted one opens labels with their own key, a plain one has none. */
type Person = Readonly<{ id: string; contentRoot?: Uint8Array }>;

describe('names of shared Team usage', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let seed = 60;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-team-usage-names-', initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' } });
        app = createAuthenticatedTestApp();
        registerTeamRoutes(app);
        registerTeamGroupRoutes(app);
        registerAccountUsageRoutes(app);
        registerPrivateLabelRecipientCensusRoute(app);
        await app.ready();
        // The day after the last recorded one, so every recorded day is over.
        vi.useFakeTimers({ toFake: ['Date'], now: START + 3 * DAY + DAY / 2 });
    }, 180_000);
    afterAll(async () => {
        vi.useRealTimers();
        await app?.close();
        await harness?.close();
    });

    const plain = async (): Promise<Person> => ({ id: (await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } })).id });
    const encrypted = async (): Promise<Person> => {
        const account = await createRotatedE2eeAccount({ seed: seed++ });
        return { id: account.accountId, contentRoot: account.rotatedRoot };
    };
    const team = async (members: readonly (readonly [Person, 'owner' | 'admin' | 'member'])[]) => (await db.team.create({ data: { name: 'Names',
        memberships: { create: members.map(([person, role]) => ({ accountId: person.id, role })) } } })).id;
    const membership = (teamId: string, person: Person) =>
        db.teamMembership.findUniqueOrThrow({ where: { teamId_accountId: { teamId, accountId: person.id } } });
    const request = (method: 'GET' | 'POST' | 'PUT', url: string, actor: Person, payload?: object) =>
        app.inject({ method, url, headers: { 'x-test-user-id': actor.id }, ...(payload ? { payload } : {}) });
    const choose = async (actor: Person, teamId: string, level: TeamUsageSharingLevelV1, includeOutside = false) => {
        const response = await request('POST', '/v1/teams/usage/sharing/set', actor, { v: 1, teamId, level, includeOutside });
        expect(response.statusCode, response.body).toBe(200);
    };
    const readOwn = async (actor: Person, teamId: string) => {
        const response = await request('GET', `${TEAM_USAGE_NAMES_PATH_V1}?teamId=${teamId}`, actor);
        expect(response.statusCode, response.body).toBe(200);
        return TeamUsageNamesV1Schema.parse(response.json());
    };
    const readUsage = async (reader: Person, teamId: string, accountId?: string) => {
        const response = await request('POST', '/v1/teams/usage/shared', reader, { v: 1, teamId, ...days, ...(accountId ? { accountId } : {}) });
        expect(response.statusCode, response.body).toBe(200);
        return { text: response.body, members: TeamSharedUsageResponseV1Schema.parse(response.json()).members };
    };
    const readNames = async (reader: Person, teamId: string, accountId?: string) => {
        const response = await request('GET', `${TEAM_SHARED_USAGE_NAMES_PATH_V1}?teamId=${teamId}${accountId ? `&accountId=${accountId}` : ''}`, reader);
        expect(response.statusCode, response.body).toBe(200);
        return { text: response.body, members: TeamSharedUsageNamesV1Schema.parse(response.json()).members };
    };
    const owed = async (actor: Person) => {
        const response = await request('GET', '/v2/teams/label-envelopes?usageNames=1', actor);
        expect(response.statusCode, response.body).toBe(200);
        return TeamLabelEnvelopeWorkV1Schema.parse(response.json()).usageNames;
    };

    /** Seals like the member's App: only for the people the Home names. */
    async function seal(actor: Person, teamId: string, membershipId: string, list: TeamUsageNameListV1, value: object) {
        const census = await request('POST', PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, actor, { owner: { kind: 'team_managers', teamId } });
        expect(census.statusCode, census.body).toBe(200);
        const { contentEncryptionMode, recipients } = PrivateLabelRecipientCensusResponseV1Schema.parse(census.json());
        expect(contentEncryptionMode).toBe(actor.contentRoot ? 'e2ee' : 'plain');
        const text = JSON.stringify(value);
        return contentEncryptionMode === 'plain' ? plainPrivateLabel(text)
            : await sealE2eePrivateLabelForCensus(recipients, teamUsageNamesBindingV1(membershipId, list), text);
    }
    async function prepareWrite(actor: Person, teamId: string) {
        const own = await readOwn(actor, teamId);
        return { v: 1, teamId, sharing: own.sharing,
            projects: await seal(actor, teamId, own.membershipId, 'projects', TeamUsageProjectNamesV1Schema.parse(Object.fromEntries(
                (own.projects?.keys ?? []).map(key => [key, { name: 'Lantern workshop', anchor: key, repository: REPOSITORY }])))),
            ...(own.sessions ? { sessions: await seal(actor, teamId, own.membershipId, 'sessions', TeamUsageSessionTitlesV1Schema.parse(Object.fromEntries(
                Object.entries(own.sessions.versions).map(([id, version]) => [id, { title: 'Mend the harbor lights', version }])))) } : {}) };
    }
    const put = (actor: Person, body: object) => request('PUT', TEAM_USAGE_NAMES_PATH_V1, actor, body);
    const write = async (actor: Person, teamId: string) => {
        const response = await put(actor, await prepareWrite(actor, teamId));
        expect(response.statusCode, response.body).toBe(200);
    };
    const open = async (reader: Person, membershipId: string, list: TeamUsageNameListV1, label: PrivateLabelReadV1 | null | undefined) => {
        const text = label ? await openCliPrivateLabelForAccount({ binding: teamUsageNamesBindingV1(membershipId, list), label, readPolicy: { kind: 'team-resource' },
            encryption: reader.contentRoot ? { type: 'rotatedContent', contentRoot: reader.contentRoot, recoveryLocator: new Uint8Array(32) } : null }) : null;
        return text === null ? null : JSON.parse(text);
    };

    /** One Session in a Project and one without, in Happier; one import from outside it. */
    async function recordUsage(person: Person) {
        const projectKey = `project-${crypto.randomUUID()}`;
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: person.id, metadata: '{}' } });
        const session = () => db.session.create({ data: { accountId: person.id, tag: crypto.randomUUID(), encryptionMode: person.contentRoot ? 'e2ee' : 'plain',
            metadata: 'sealed', metadataVersion: 7 } });
        const [inProject, alone] = [await session(), await session()];
        const cost = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
        const tokens = (total: number) => ({ input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total });
        const inHappier = { source: 'runtime', isCumulative: false, scope: 'turn_delta', agentId: 'codex', modelId: 'gpt-5.4', cost,
            metadata: { usageAccounting: { path: 'runtime', status: 'unknown', asOfMs: START } } };
        for (const event of [
            { ...inHappier, observedAt: START, sessionId: inProject.id, turnId: 'a', projectKey, tokens: tokens(100) },
            { ...inHappier, observedAt: START + DAY, sessionId: alone.id, turnId: 'b', tokens: tokens(20) },
            { source: 'codex-native', isCumulative: false, scope: 'turn_delta', observedAt: START + DAY, agentId: 'codex', modelId: 'gpt-5.4', cost,
                externalKey: 'import', projectKey: `outside-${projectKey}`, tokens: tokens(3),
                subject: { kind: 'native', machineId: machine.id, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                    sourceRootKey: 'root', nativeSessionKey: 'thread' } },
        ]) {
            const response = await request('POST', '/v2/usage-events', person, event);
            expect(response.statusCode, response.body).toBe(200);
        }
        await settleUsageCount(person.id);
        return { projectKey, inProject: inProject.id, alone: alone.id };
    }

    it('adds up a member\'s Projects from level Projects, and their Sessions only at the highest level for that member alone', async () => {
        const [owner, member, other] = [await plain(), await plain(), await plain()];
        const teamId = await team([[owner, 'owner'], [member, 'member'], [other, 'member']]);
        const used = await recordUsage(member);
        await recordUsage(other);
        const usageOf = async (accountId?: string) => (await readUsage(owner, teamId, accountId)).members.find(row => row.accountId === member.id)!.usage!;
        const amounts = (rows: readonly { key: string; tokens: { total: number | null } }[] | undefined) =>
            rows && Object.fromEntries(rows.map(row => [row.key, row.tokens.total]));

        await choose(member, teamId, 'totals');
        const totals = await readUsage(owner, teamId, member.id);
        expect(totals.members[0]!.usage).not.toHaveProperty('projects');
        for (const id of Object.values(used)) expect(totals.text).not.toContain(id);

        await choose(member, teamId, 'projects');
        const projects = await readUsage(owner, teamId, member.id);
        expect(amounts(projects.members[0]!.usage!.projects)).toEqual({ [used.projectKey]: 100, unknown: 20 });
        expect(projects.text).not.toContain(used.inProject);

        await choose(member, teamId, 'sessions');
        expect((await usageOf()).sessions).toBeUndefined();
        const alone = await readUsage(owner, teamId, member.id);
        expect(alone.members.map(row => row.accountId)).toEqual([member.id]);
        expect(amounts(alone.members[0]!.usage!.sessions)).toEqual({ [used.inProject]: 100, [used.alone]: 20 });
        expect(alone.members[0]!.usage!.totals.tokens.total).toBe(120);
        // Somebody who isn't in this Team is nobody here.
        expect((await readUsage(owner, teamId, (await plain()).id)).members).toEqual([]);
    });

    it('asks the member\'s App for exactly the names the Team can see', async () => {
        const [owner, member] = [await plain(), await plain()];
        const teamId = await team([[owner, 'owner'], [member, 'member']]);
        const used = await recordUsage(member);
        const membershipId = (await membership(teamId, member)).id;
        const resolveKey = vi.spyOn(usageCost, 'resolveUsageContributionDimensionKey');
        const lookedUpSessions = () => resolveKey.mock.calls.some(([, dimension]) => dimension === 'session');
        try {
            for (const level of ['none', 'totals'] as const) {
                await choose(member, teamId, level);
                expect(await readOwn(member, teamId)).toEqual({ membershipId, sharing: { level, includeOutside: false } });
            }
            await choose(member, teamId, 'projects');
            expect(await readOwn(member, teamId)).toEqual({ membershipId, sharing: { level: 'projects', includeOutside: false },
                projects: { label: null, keys: [used.projectKey] } });
            expect(lookedUpSessions()).toBe(false);

            await choose(member, teamId, 'sessions', true);
            const sessions = await readOwn(member, teamId);
            expect([...sessions.projects!.keys].sort()).toEqual([`outside-${used.projectKey}`, used.projectKey].sort());
            expect(sessions.sessions).toEqual({ label: null, versions: { [used.inProject]: 7, [used.alone]: 7 } });
            expect(lookedUpSessions()).toBe(true);
        } finally {
            resolveKey.mockRestore();
        }
    });

    it('keeps an encrypted member\'s names unreadable for the Home and opens them for its encrypted owners and admins only', async () => {
        const [owner, admin, plainAdmin, member, peer] = [await encrypted(), await encrypted(), await plain(), await encrypted(), await encrypted()];
        const teamId = await team([[owner, 'owner'], [admin, 'admin'], [plainAdmin, 'admin'], [member, 'member'], [peer, 'member']]);
        const used = await recordUsage(member);
        await choose(member, teamId, 'sessions');
        await write(member, teamId);

        const stored = await membership(teamId, member);
        for (const column of [stored.usageProjectNames, stored.usageSessionTitles]) {
            expect(column).toBeTruthy();
            for (const name of ['Lantern', 'harbor', 'lantern', 'github', used.projectKey, used.inProject]) expect(column).not.toContain(name);
            // Nobody else holds a key: neither another member nor an admin without encryption.
            expect(JSON.parse(column!).recipients.map((row: { accountId: string }) => row.accountId).sort())
                .toEqual([owner.id, admin.id, member.id].sort());
        }
        for (const reader of [owner, admin]) {
            const shown = (await readNames(reader, teamId, member.id)).members[0]!;
            expect(await open(reader, shown.membershipId, 'projects', shown.projects)).toEqual({
                [used.projectKey]: { name: 'Lantern workshop', anchor: used.projectKey, repository: REPOSITORY } });
            expect(await open(reader, shown.membershipId, 'sessions', shown.sessions)).toMatchObject({
                [used.inProject]: { title: 'Mend the harbor lights', version: 7 } });
        }
        // The Team's answer has no Session titles, not even sealed.
        expect((await readNames(owner, teamId)).members).toEqual([expect.not.objectContaining({ sessions: expect.anything() })]);
        const unopened = (await readNames(plainAdmin, teamId)).members[0]!;
        expect(unopened.projects).toMatchObject({ content: { t: 'encrypted' } });
        expect(unopened.projects?.recipientEnvelope).toBeFalsy();
        // The member's App reads its own list back to add to it.
        expect(await open(member, stored.id, 'sessions', (await readOwn(member, teamId)).sessions!.label)).toHaveProperty(used.alone);
    });

    it('shows a plain member\'s names to plain and encrypted admins', async () => {
        const [owner, admin, member] = [await plain(), await encrypted(), await plain()];
        const teamId = await team([[owner, 'owner'], [admin, 'admin'], [member, 'member']]);
        const used = await recordUsage(member);
        await choose(member, teamId, 'projects');
        expect((await readNames(owner, teamId)).members[0]).toMatchObject({ accountId: member.id, projects: null });
        await write(member, teamId);
        for (const reader of [owner, admin]) {
            const shown = (await readNames(reader, teamId, member.id)).members[0]!;
            expect(await open(reader, shown.membershipId, 'projects', shown.projects)).toHaveProperty([used.projectKey, 'name'], 'Lantern workshop');
            expect(shown).not.toHaveProperty('sessions');
        }
        // Readable text for an encrypted Account would be a leak, so the Home refuses it.
        const mixed = await encrypted();
        const mixedTeam = await team([[owner, 'owner'], [mixed, 'member']]);
        await choose(mixed, mixedTeam, 'projects');
        const refused = await put(mixed, { ...await prepareWrite(mixed, mixedTeam), projects: plainPrivateLabel('{}') });
        expect([refused.statusCode, refused.json().error]).toEqual([400, 'invalid_team_input']);
    });

    it('is read by effective owners and admins only, and shows nobody who is suspended', async () => {
        const [owner, former, member, stranger] = [await encrypted(), await encrypted(), await encrypted(), await encrypted()];
        const teamId = await team([[owner, 'owner'], [former, 'admin'], [member, 'member']]);
        await recordUsage(member);
        await choose(member, teamId, 'projects');
        await write(member, teamId);
        expect((await readNames(former, teamId)).members).toHaveLength(1);
        const refusal = async (actor: Person) => {
            const response = await request('GET', `${TEAM_SHARED_USAGE_NAMES_PATH_V1}?teamId=${teamId}`, actor);
            return [response.statusCode, response.json().error];
        };
        expect(await owed(member)).toEqual([]);
        await db.teamMembership.update({ where: { teamId_accountId: { teamId, accountId: former.id } }, data: { role: 'member' } });
        expect(await refusal(former)).toEqual([403, 'team_forbidden']);
        expect(await refusal(member)).toEqual([403, 'team_forbidden']);
        expect(await refusal(stranger)).toEqual([404, 'team_not_found']);
        // The former admin's copy of the key goes with the next write, which is due at once.
        expect(await owed(member)).toEqual([teamId]);
        await write(member, teamId);
        expect((await membership(teamId, member)).usageProjectNames).not.toContain(former.id);
        expect(await owed(member)).toEqual([]);

        const audience = async () => (await request('POST', PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, member, { owner: { kind: 'team_managers', teamId } })).statusCode;
        expect(await audience()).toBe(200);
        await db.teamMembership.update({ where: { teamId_accountId: { teamId, accountId: member.id } }, data: { status: 'suspended' } });
        expect(await audience()).toBe(403);
        expect((await readNames(owner, teamId)).members).toEqual([]);
        expect(await owed(member)).toEqual([]);
        // Suspended, they can still take everything back.
        await choose(member, teamId, 'none');
        expect(await membership(teamId, member)).toMatchObject({ usageProjectNames: null, usageSessionTitles: null });
    });

    it('deletes names with the choice that covered them, and a late write can\'t bring them back', async () => {
        const [owner, member] = [await encrypted(), await encrypted()];
        const teamId = await team([[owner, 'owner'], [member, 'member']]);
        await recordUsage(member);
        const kept = async () => {
            const row = await membership(teamId, member);
            return [row.usageProjectNames !== null, row.usageSessionTitles !== null];
        };
        await choose(member, teamId, 'sessions', true);
        await write(member, teamId);
        expect(await kept()).toEqual([true, true]);
        const late = await prepareWrite(member, teamId);

        await choose(member, teamId, 'projects', true);
        expect(await kept()).toEqual([true, false]);
        await choose(member, teamId, 'projects', false);
        expect(await kept()).toEqual([false, false]);
        await write(member, teamId);
        await choose(member, teamId, 'totals');
        expect(await kept()).toEqual([false, false]);
        expect((await readNames(owner, teamId)).members).toEqual([]);

        const refused = await put(member, late);
        expect([refused.statusCode, refused.json().error]).toEqual([409, 'team_conflict']);
        // Nor does it help to claim the choice of now: totals cover no names.
        const claimed = await put(member, { ...late, sharing: { level: 'totals', includeOutside: false } });
        expect([claimed.statusCode, claimed.json().error]).toEqual([400, 'invalid_team_input']);
        expect(await kept()).toEqual([false, false]);
    });

    it('is owed after a choice, after each finished day, and for a new admin', async () => {
        const [owner, member, late] = [await encrypted(), await encrypted(), await encrypted()];
        const teamId = await team([[owner, 'owner'], [member, 'member'], [late, 'member']]);
        await recordUsage(member);
        expect(await owed(member)).toEqual([]);
        expect(await inTx(tx => hasTeamLabelEnvelopeRepairCandidatesInTx(tx, member.id), { readOnly: true })).toBe(false);
        await choose(member, teamId, 'projects');
        expect(await inTx(tx => hasTeamLabelEnvelopeRepairCandidatesInTx(tx, member.id), { readOnly: true })).toBe(true);
        expect(await owed(member)).toEqual([teamId]);
        // An App from before this version reads an answer it knows.
        expect((await request('GET', '/v2/teams/label-envelopes', member)).json()).toEqual({ teams: [] });
        const beforePromotion = await prepareWrite(member, teamId);
        await write(member, teamId);
        expect(await owed(member)).toEqual([]);

        await db.teamMembership.update({ where: { teamId_accountId: { teamId, accountId: late.id } }, data: { role: 'admin' } });
        expect(await owed(member)).toEqual([teamId]);
        const incomplete = await put(member, beforePromotion);
        expect([incomplete.statusCode, incomplete.json().error]).toEqual([409, 'team_conflict']);
        await write(member, teamId);
        const shown = (await readNames(late, teamId)).members[0]!;
        expect(Object.keys(await open(late, shown.membershipId, 'projects', shown.projects))).toHaveLength(1);
        expect(await owed(member)).toEqual([]);

        const now = Date.now();
        try {
            vi.setSystemTime(START + 4 * DAY);
            expect(await owed(member)).toEqual([teamId]);
        } finally {
            vi.setSystemTime(now);
        }
    });

    it('wakes the Team\'s owners and admins when names arrive, and nobody else', async () => {
        const [owner, member, peer] = [await plain(), await plain(), await plain()];
        const teamId = await team([[owner, 'owner'], [member, 'member'], [peer, 'member']]);
        await recordUsage(member);
        await choose(member, teamId, 'projects');
        const body = await prepareWrite(member, teamId);
        const sequences = async () => Promise.all([owner, member, peer].map(async ({ id }) => (await db.account.findUniqueOrThrow({ where: { id } })).seq));
        const before = await sequences();
        expect((await put(member, body)).statusCode).toBe(200);
        const after = await sequences();
        expect(after.map((seq, index) => seq > before[index]!)).toEqual([true, false, false]);
    });
});

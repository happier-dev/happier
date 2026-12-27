import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { listSessionsForAccount } from './service';
import { createV2SessionListServerTiming } from './timing';

const OWN_SESSIONS = 120;
const LIMIT = 50;

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('My work with a Team Follow default (PostgreSQL)', () => {
    const statements: Array<Readonly<{ query: string; params: readonly unknown[] }>> = [];
    let explain: Client;
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HAPPIER_FEATURE_SHARING__SESSION__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_TEAMS__ENABLED', '1');
        initDbPostgres({ onDriverStatement: ({ query, params }) => { statements.push({ query, params: [...params] }); } });
        await db.$connect();
        explain = new Client({ connectionString: process.env.DATABASE_URL });
        await explain.connect();
    });
    afterAll(async () => { await explain?.end(); await shutdownDbClient(); vi.unstubAllEnvs(); });

    // Few reachable Sessions under a large Home is the dear shape: walking the activity order would read everybody's Sessions first.
    it.each([
        { shape: 'few Team Sessions, large Home', members: 200, teamSessions: 10, otherSessions: 20_000, groupSessions: 0 },
        { shape: 'large Team', members: 200, teamSessions: 2_000, otherSessions: 0, groupSessions: 0 },
        { shape: 'Team on, Group off, large Home', members: 200, teamSessions: 10, otherSessions: 20_000, groupSessions: 10 },
    ])('reads My work with a Team default like the unfiltered list: $shape', async ({ members, teamSessions, otherSessions, groupSessions }) => {
        const prefix = `follow-page-${randomUUID()}`;
        const people = Array.from({ length: members }, (_, index) => `${prefix}-p-${index}`);
        const viewerId = people[0]!;
        await db.account.createMany({ data: people.map(id => ({ id, publicKey: id, encryptionMode: 'plain',
            sessionAutoFollowAssigned: false, sessionAutoFollowDirect: false, sessionAutoFollowTeam: false, sessionAutoFollowGroup: false })) });
        const team = await db.team.create({ data: { name: prefix } });
        await db.teamMembership.createMany({ data: people.map((accountId, index) => ({ teamId: team.id, accountId, role: index === 1 ? 'owner' : 'member' })) });
        const row = (id: string, accountId: string, at: number) => ({ id, tag: id, accountId, encryptionMode: 'plain',
            metadata: '{"v":1}', metadataLayoutVersion: 1, ownerMetadata: '{"t":"plain","v":{"v":1}}', currentStorageState: 'hosted',
            meaningfulActivityAt: new Date(at) });
        const shared = Array.from({ length: teamSessions }, (_, index) => `${prefix}-t-${String(index).padStart(5, '0')}`);
        await db.session.createMany({ data: shared.map((id, index) => row(id, people[1 + index % (members - 1)]!, 1_700_000_000_000 + index * 2_000)) });
        for (let offset = 0; offset < otherSessions; offset += 2_000) {
            await db.session.createMany({ data: Array.from({ length: 2_000 }, (_, index) =>
                row(`${prefix}-x-${offset + index}`, people[1 + index % (members - 1)]!, 1_800_000_000_000 + (offset + index) * 1_000)) });
        }
        // The viewer's own Sessions lie between the Team's, so both kinds share a page.
        await db.session.createMany({ data: Array.from({ length: OWN_SESSIONS }, (_, index) =>
            row(`${prefix}-o-${index}`, viewerId, 1_700_000_000_001 + (teamSessions - 1 - index) * 2_000)) });
        await db.sessionGrant.createMany({ data: shared.map(sessionId => ({ principalKind: 'team', teamId: team.id, sessionId, effectiveAt: new Date(1) })) });
        if (groupSessions > 0) {
            const group = await db.teamGroup.create({ data: { teamId: team.id, name: '{"t":"plain","v":"Group"}' } });
            const membership = await db.teamMembership.findFirstOrThrow({ where: { teamId: team.id, accountId: viewerId } });
            await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id } });
            const groupShared = Array.from({ length: groupSessions }, (_, index) => `${prefix}-g-${index}`);
            await db.session.createMany({ data: groupShared.map((id, index) => row(id, people[1]!, 1_700_000_000_500 + index * 2_000)) });
            await db.sessionGrant.createMany({ data: groupShared.map(sessionId => ({ principalKind: 'group', teamGroupId: group.id, sessionId, effectiveAt: new Date(1) })) });
        }
        await db.$executeRawUnsafe('ANALYZE');

        const measure = async (scope: 'my_work' | 'all_accessible', cursor?: string) => {
            statements.length = 0;
            const page = await listSessionsForAccount({
                userId: viewerId, authentication: createPresentUserSessionAccessAuthentication(),
                source: { kind: 'query', query: SessionListQueryV1Schema.parse({
                    v: 1, storage: 'active', scope, attention: 'any', includeInactive: true, includeAttention: cursor === undefined,
                    audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, limit: LIMIT, ...(cursor ? { cursor } : {}),
                }) },
                rowRepresentabilityWhere: {}, timing: createV2SessionListServerTiming({ headers: {} }),
            });
            const selects = statements.filter(statement => /^\s*(SELECT|WITH)\b/i.test(statement.query));
            let plannedCost = 0;
            for (const { query, params } of selects) {
                const explained = await explain.query(`EXPLAIN (FORMAT JSON) ${query}`, [...params]);
                plannedCost += explained.rows[0]['QUERY PLAN'][0].Plan['Total Cost'];
            }
            const ids = page?.sessions.map(session => session.id) ?? [];
            const cost = { statements: selects.length, plannedCost, returned: ids.length,
                fromTeam: ids.filter(id => id.startsWith(`${prefix}-t-`)).length, fromGroup: ids.filter(id => id.startsWith(`${prefix}-g-`)).length };
            expect(new Set(ids).size).toBe(ids.length);
            return { cost, next: page?.nextCursor ?? undefined };
        };
        const pages = async (scope: 'my_work' | 'all_accessible') => {
            const first = await measure(scope);
            expect(first.next).toBeDefined();
            return [first.cost, (await measure(scope, first.next)).cost] as const;
        };
        const off = await pages('my_work');
        expect(off.map(cost => cost.fromTeam)).toEqual([0, 0]);
        await db.account.update({ where: { id: viewerId }, data: { sessionAutoFollowTeam: true } });
        const on = await pages('my_work');
        const all = await pages('all_accessible');
        expect(on[0].fromTeam).toBeGreaterThan(0);
        for (const index of [0, 1] as const) {
            expect(on[index].returned).toBe(LIMIT);
            expect(on[index].fromGroup).toBe(0);
            // The Team's branch asks once for each of the 5 kinds of Session activity: in the first page and in its attention
            // group, or twice in a next page (same moment, earlier). Rows of other people then need 2 relation reads.
            expect.soft(on[index].statements).toBeLessThanOrEqual(off[index].statements + 12);
            // Catches the Team relationship as one more OR beside the person's own reads: PostgreSQL then plans a read of every
            // Session in the Home, twice as dear as the whole unfiltered page, and compiles it because of that planned cost.
            expect.soft(on[index].plannedCost - off[index].plannedCost).toBeLessThanOrEqual(all[index].plannedCost);
        }
    }, 300_000);
});

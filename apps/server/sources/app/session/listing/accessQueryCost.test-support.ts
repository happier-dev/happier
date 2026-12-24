import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { expect, vi } from 'vitest';
import { computeAccountActivityBadgeCountsInTx } from '@/app/activity/accountActivityBadge';
import { resolveSessionAccessForOperation } from '@/app/session/access/sessionAccess';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { resolveEffectiveSessionAccessWhere } from '@/app/session/access/sessionAccessWhere';
import { countSessionPersonalAttentionRowsInTx } from '@/app/session/personal/queries';
import { db } from '@/storage/db';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { findV2SessionListCandidatePage, V2_SESSION_LIST_ORDER_BY } from './page';

const HISTORY = 2_400;
const MACHINES = 400;
const PAGE = 20;
const NOW = new Date('2026-01-02T00:00:00Z');

export async function verifySessionAccessQueryCost(provider: 'postgres' | 'sqlite') {
    const prefix = 'session-access-cost-' + randomUUID();
    vi.stubEnv('HAPPIER_FEATURE_SHARING_SESSION__ENABLED', '1');
    const viewer = await db.account.create({ data: { publicKey: prefix + '-viewer', encryptionMode: 'plain' } });
    const author = await db.account.create({ data: { publicKey: prefix + '-author', encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: prefix } });
    const machineIds = Array.from({ length: MACHINES }, (_, i) => prefix + '-machine-' + i);
    const historyIds = Array.from({ length: HISTORY }, (_, i) => prefix + '-history-' + String(i).padStart(4, '0'));
    const cases = [
        { kind: 'owner', expected: true },
        { kind: 'direct', expected: true },
        { kind: 'team', expected: true },
        { kind: 'guest-group', expected: true },
        { kind: 'guest-team', expected: false },
        { kind: 'foreign', expected: false },
    ] as const;
    const subjects = cases.map(row => ({ ...row, id: prefix + '-' + row.kind }));
    const discussionIds = historyIds.map(id => id + '-discussion');
    const sqlEvents: Prisma.QueryEvent[] = [];
    const client = await createDbMaintenanceClient(provider, undefined, { log: [{ emit: 'event', level: 'query' }] });
    onDbClientQuery(client, event => { sqlEvents.push(event); });
    const metrics = { sessionRows: 0, discussionRows: 0, rawRows: 0 };
    const resetMetrics = () => {
        sqlEvents.length = 0;
        metrics.sessionRows = 0;
        metrics.discussionRows = 0;
        metrics.rawRows = 0;
    };
    const measuredClient = client.$extends({
        query: {
            async $allOperations({ operation, args, query }) {
                const result = await query(args);
                if (operation === '$queryRaw' && Array.isArray(result)) metrics.rawRows += result.length;
                return result;
            },
            session: { async findMany({ args, query }) {
                const rows = await query(args);
                metrics.sessionRows += rows.length;
                return rows;
            } },
            discussion: { async findMany({ args, query }) {
                const rows = await query(args);
                metrics.discussionRows += rows.length;
                return rows;
            } },
        },
    });
    // Preserve the generated transaction type while forwarding real queries through the observer.
    const countedClient = new Proxy(client, {
        get(_target, property) {
            const value = Reflect.get(measuredClient, property, measuredClient);
            return typeof value === 'function' ? value.bind(measuredClient) : value;
        },
    });
    try {
        const guestTeam = await db.team.create({ data: { name: prefix + '-guest' } });
        await db.teamMembership.create({ data: { accountId: viewer.id, teamId: team.id, role: 'member' } });
        const guest = await db.teamMembership.create({ data: { accountId: viewer.id, teamId: guestTeam.id, role: 'guest' } });
        const group = await db.teamGroup.create({ data: { teamId: guestTeam.id, name: storedPlainPrivateLabel(prefix) } });
        await db.teamGroupMembership.create({ data: { teamId: guestTeam.id, teamGroupId: group.id, teamMembershipId: guest.id } });
        await db.machine.createMany({ data: machineIds.map(id => ({ id, accountId: viewer.id, metadata: '{}' })) });
        for (let offset = 0; offset < HISTORY; offset += 200) {
            const ids = historyIds.slice(offset, offset + 200);
            const discussions = discussionIds.slice(offset, offset + 200);
            await db.session.createMany({ data: ids.map(id => ({
                id, tag: id, accountId: viewer.id, encryptionMode: 'plain', metadata: '{}',
                seq: 4, meaningfulActivityAt: new Date(1), createdAt: new Date(1),
            })) });
            await db.accountSessionReadState.createMany({ data: ids.map(sessionId => ({
                sessionId, accountId: viewer.id, lastViewedSessionSeq: 4,
            })) });
            await db.discussion.createMany({ data: discussions.map((id, i) => ({
                id, ownerAccountId: viewer.id, encryptionMode: 'plain', dataEncryptionKey: Buffer.alloc(0),
                anchorSessionId: ids[i], creationLocalId: id, creationEqualityEvidenceV1: {}, titleContent: { t: 'plain', v: 'Title' },
                messageSeq: 1, lastMessageAt: NOW,
            })) });
            await db.discussionReadState.createMany({ data: discussions.map(discussionId => ({
                discussionId, accountId: viewer.id, lastReadSeq: discussionId === discussionIds.at(-1) ? 0 : 1,
            })) });
            await db.discussionMessage.createMany({ data: discussions.map(discussionId => ({
                discussionId, localId: discussionId, requestEqualityEvidenceV1: {}, seq: 1, authorAccountId: author.id,
                content: { t: 'plain', v: 'Message' }, createdAt: NOW,
            })) });
        }
        await db.session.createMany({ data: subjects.map(({ id, kind }) => ({
            id, tag: id, accountId: kind === 'owner' ? viewer.id : author.id, encryptionMode: 'plain',
            metadata: '{}', seq: 1, meaningfulActivityAt: NOW, createdAt: NOW,
        })) });
        await db.sessionGrant.createMany({ data: [
            { sessionId: subjects[1].id, principalKind: 'account', accountId: viewer.id, createdByAccountId: author.id },
            { sessionId: subjects[2].id, principalKind: 'team', teamId: team.id },
            { sessionId: subjects[3].id, principalKind: 'group', teamGroupId: group.id },
            { sessionId: subjects[4].id, principalKind: 'team', teamId: guestTeam.id },
        ].map(value => ({ ...value, accessLevel: 'view', effectiveAt: value.principalKind === 'account' ? null : NOW })) });
        const authentication = createPresentUserSessionAccessAuthentication();
        await client.$transaction(async tx => {
            const access = await resolveEffectiveSessionAccessWhere({
                tx, mode: 'effective_access_v1', accountId: viewer.id, capability: 'readTranscript', authentication,
            });
            const admitted = new Set((await tx.session.findMany({
                where: { AND: [access.where, { id: { in: subjects.map(row => row.id) } }] }, select: { id: true },
            })).map(row => row.id));
            for (const { kind, id, expected } of subjects) {
                const point = await resolveSessionAccessForOperation(tx, {
                    accountId: viewer.id, sessionId: id, capability: 'readTranscript', authentication,
                });
                expect(point.status === 'allowed', kind).toBe(expected);
                expect(admitted.has(id), kind).toBe(point.status === 'allowed');
            }
        });
        resetMetrics();
        let listJsCandidates = 0;
        const page = await countedClient.$transaction(async tx => {
            const access = await resolveEffectiveSessionAccessWhere({
                tx, mode: 'effective_access_v1', accountId: viewer.id, capability: 'readTranscript', authentication,
            });
            return findV2SessionListCandidatePage({
                userId: viewer.id, orderBy: V2_SESSION_LIST_ORDER_BY, limit: PAGE, candidateLimit: PAGE,
                onCandidatesExamined: count => { listJsCandidates += count; },
                source: { kind: 'effective', reader: tx, baseWhere: access.where, baseWhereBranches: access.queryBranches,
                    accessMode: 'effective_access_v1', collectiveAccessSnapshot: access.collectiveAccessSnapshot },
            });
        });
        console.info('SESSION_ACCESS_LIST_COST', JSON.stringify({
            provider, sqlStatements: sqlEvents.length, ...metrics, jsCandidates: listJsCandidates, returned: page.rows.length,
        }));
        expect(page.rows).toHaveLength(PAGE);
        expect(new Set(page.rows.filter(row => row.meaningfulActivityAt?.getTime() === NOW.getTime()).map(row => row.id))).toEqual(
            new Set(subjects.filter(row => row.expected).map(row => row.id)),
        );
        expect(listJsCandidates).toBe(PAGE);

        resetMetrics();
        const count = await countedClient.$transaction(tx =>
            computeAccountActivityBadgeCountsInTx(tx, [viewer.id, author.id], authentication));
        console.info('SESSION_ACCESS_BADGE_COST', JSON.stringify({
            provider, sqlStatements: sqlEvents.length, ...metrics, sessionJsCandidates: metrics.sessionRows,
            viewerCount: count.get(viewer.id),
        }));
        const badgeQueries = sqlEvents.filter(event => event.query.includes('WITH signal_ids AS')
            || event.query.includes('SELECT d.id, d.'));
        expect(count.get(viewer.id)).toBe(1);
        expect(count.get(author.id)).toBe(0);
        expect.soft(metrics.discussionRows).toBeLessThan(20);
        expect.soft(metrics.sessionRows).toBeLessThan(20);

        resetMetrics();
        const singleCount = await countedClient.$transaction(async tx => {
            const access = await resolveEffectiveSessionAccessWhere({
                tx, mode: 'effective_access_v1', accountId: viewer.id, capability: 'readTranscript', authentication,
            });
            return countSessionPersonalAttentionRowsInTx(tx, {
                accountId: viewer.id, authentication, where: access.where, qualifiedTeamIds: access.qualifiedTeamIds,
            });
        });
        console.info('SESSION_ACCESS_ATTENTION_COST', JSON.stringify({
            provider, sqlStatements: sqlEvents.length, ...metrics, sessionJsCandidates: metrics.sessionRows, count: singleCount,
        }));
        expect(singleCount).toBe(1);
        expect(metrics.sessionRows).toBeLessThan(20);

        const attentionQueries = sqlEvents.filter(event => event.query.includes('WITH signal_ids AS'));

        // The projector clamps a retained cursor to the visible Session sequence.
        await db.session.update({ where: { id: historyIds[0] }, data: { seq: 1, latestReadyEventSeq: 2 } });
        const afterRewind = await client.$transaction(async tx => {
            const access = await resolveEffectiveSessionAccessWhere({
                tx, mode: 'effective_access_v1', accountId: viewer.id, capability: 'readTranscript', authentication,
            });
            return countSessionPersonalAttentionRowsInTx(tx, {
                accountId: viewer.id, authentication, where: access.where, qualifiedTeamIds: access.qualifiedTeamIds,
            });
        });
        expect(afterRewind).toBe(2);

        if (process.env.HAPPIER_TEST_SESSION_ACCESS_EXPLAIN === '1') {
            const statements = [...badgeQueries, ...attentionQueries];
            for (const { query, params } of statements) {
                const bindings: unknown[] = JSON.parse(params);
                const plan = await client.$queryRawUnsafe(
                    (provider === 'postgres' ? 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' : 'EXPLAIN QUERY PLAN ') + query,
                    ...bindings,
                );
                console.info('SESSION_ACCESS_EXPLAIN', JSON.stringify({ provider, query, bindings, plan },
                    (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value));
            }
        }
    } finally {
        await client.$disconnect();
        await db.discussion.deleteMany({ where: { ownerAccountId: viewer.id } });
        await db.session.deleteMany({ where: { accountId: { in: [viewer.id, author.id] } } });
        await db.machine.deleteMany({ where: { accountId: viewer.id } });
        await db.team.deleteMany({ where: { name: { in: [prefix, prefix + '-guest'] } } });
        await db.account.deleteMany({ where: { id: { in: [viewer.id, author.id] } } });
        vi.unstubAllEnvs();
    }
}

import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { databaseQueryDurationHistogram } from '@/app/monitoring/metrics/databaseDriverMetrics';
import { db } from '@/storage/db';
import { putSessionAccessGrantInTx } from '@/app/session/access/sessionAccessGrantService';
import { inTx, type Tx } from '@/storage/inTx';
import { readSessionFollowRuleProgressInTx, writeSessionFollowRuleProgressInTx } from './sessionFollowRuleProgress';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { getAccountFollowRule, listAccountFollowRules, removeAccountFollowRule, setAccountFollowRule } from './accountFollowRuleService';
import { createSessionMessage } from '@/app/session/sessionWriteService';
import { listSessionsForAccount } from '@/app/session/listing/service';
import { createV2SessionListServerTiming } from '@/app/session/listing/timing';
import { buildSessionFollowRulePhysicalKeyV1, ListSessionFollowRulesResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { sealSessionFollowRuleContentV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleContentCodecV1';
import { encodeAccountScopedKvJson } from '@/app/kv/accountScopedKv';
import { decodeBase64 } from 'privacy-kit';
import { updateAccountFollowCreationPreferencesInTx } from './accountFollowCreationPreferences';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSessionReadBatchRoute } from '@/app/api/routes/session/registerSessionReadBatchRoute';
import { loadSessionViewerProjection } from '@/app/session/personal/projection';
import { SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import type { SessionListScopeV1 } from '@happier-dev/protocol/sessions/listing/query';

describe('private Follow rule service (SQLite)', () => {
    let harness: LightSqliteHarness;
    let previousStoragePolicy: string | undefined;
    beforeAll(async () => {
        previousStoragePolicy = process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY;
        process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = 'optional';
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-follow-rule-undo-', initAuth: false, env: {
            METRICS_ENABLED: '1', HAPPIER_SQL_TELEMETRY: '1', HAPPIER_FEATURE_SHARING__SESSION__ENABLED: '1',
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        } });
    }, 180_000);
    afterAll(async () => {
        await harness?.close();
        if (previousStoragePolicy === undefined) delete process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY;
        else process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = previousStoragePolicy;
    });

    it.each(['plain', 'e2ee'] as const)('adds enabled relationship candidates without enrolling %s viewers', async encryptionMode => {
        const viewer = await db.account.create({ data: {
            encryptionMode, ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : {}),
            sessionAutoFollowAssigned: false,
        } });
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Default Follow Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: '{"t":"plain","v":"Group"}' } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id } });
        const create = (accountId: string, extra: { responsibleAccountId?: string; pendingBlockedCount?: number } = {}) => db.session.create({
            data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: '{"v":1}',
                ownerMetadata: '{"t":"plain","v":{"v":1}}', ...extra },
        });
        const assigned = await create(owner.id, { responsibleAccountId: viewer.id });
        await create(owner.id, { responsibleAccountId: viewer.id });
        const direct = await create(owner.id);
        const teamShared = await create(owner.id);
        const groupShared = await create(owner.id);
        await create(viewer.id);
        const effectiveAt = new Date();
        await db.sessionGrant.createMany({ data: [
            { principalKind: 'account', sessionId: assigned.id, accountId: viewer.id, createdByAccountId: owner.id },
            { principalKind: 'account', sessionId: direct.id, accountId: viewer.id, createdByAccountId: owner.id },
            { principalKind: 'team', sessionId: teamShared.id, teamId: team.id, createdByAccountId: owner.id, effectiveAt },
            { principalKind: 'group', sessionId: groupShared.id, teamGroupId: group.id, createdByAccountId: owner.id, effectiveAt },
        ] });
        const authentication = createPresentUserSessionAccessAuthentication();
        const read = () => listSessionsForAccount({ userId: viewer.id, authentication,
            source: { kind: 'query', query: { v: 1, storage: 'active', scope: 'all_accessible', includeInactive: true,
                attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
                includeAttention: false, accountFollowCandidates: true } },
            rowRepresentabilityWhere: {}, timing: createV2SessionListServerTiming({}) });
        const readIds = async () => (await read())?.sessions.map(session => session.id).sort();
        expect(await readIds()).toEqual([]);
        const off = { sessionAutoFollowAssigned: false, sessionAutoFollowDirect: false,
            sessionAutoFollowTeam: false, sessionAutoFollowGroup: false };
        for (const [field, ids] of [
            ['sessionAutoFollowAssigned', [assigned.id]],
            ['sessionAutoFollowDirect', [assigned.id, direct.id]],
            ['sessionAutoFollowTeam', [teamShared.id]],
            ['sessionAutoFollowGroup', [groupShared.id]],
        ] as const) {
            await db.account.update({ where: { id: viewer.id }, data: { ...off, [field]: true } });
            expect.soft(await readIds(), field).toEqual([...ids].sort());
        }
        await db.account.update({ where: { id: viewer.id }, data: { ...off, sessionAutoFollowTeam: true } });
        const measured = await captureSqlTelemetry(read);
        console.info('Default-only candidate SQL statements', encryptionMode, measured.summary?.sqlCount, measured.summary?.ormCount);
        expect.soft(measured.result?.sessions.map(session => session.id)).toEqual([teamShared.id]);
        const unrelated = await create(viewer.id, { pendingBlockedCount: 1 });
        const receiver = { kind: 'account' } as const;
        const ruleId = randomUUID();
        const content = sealSessionFollowRuleContentV1({
            writePolicy: admitAccountWritePolicy({ mode: encryptionMode, accountScopedWriteV2At: null }),
            ruleId, receiver, mode: encryptionMode,
            material: encryptionMode === 'e2ee' ? { type: 'legacy', secret: new Uint8Array(32).fill(7) } : null,
            definition: { v: 1, enabled: true, filter: normalizeSessionListFilterV1({ scope: 'all_accessible', startedBy: ['you'] }),
                policy: { preset: 'everything' } },
        });
        expect(await setAccountFollowRule({ accountId: viewer.id, authentication, ruleId,
            mutation: { receiver, expectedVersion: -1, content } })).toMatchObject({ ok: true });
        expect.soft(await readIds()).toEqual([teamShared.id, unrelated.id].sort());
        await db.account.update({ where: { id: viewer.id }, data: off });
        expect(await readIds()).toEqual([unrelated.id]);
        expect(await db.accountSessionFollow.count({ where: { accountId: viewer.id } })).toBe(0);
    });

    it('puts Sessions of an enabled Team or Group default into My work while the default and the share last', async () => {
        const off = { sessionAutoFollowAssigned: false, sessionAutoFollowDirect: false,
            sessionAutoFollowTeam: false, sessionAutoFollowGroup: false };
        const viewer = await db.account.create({ data: { encryptionMode: 'plain', ...off } });
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'My work Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: '{"t":"plain","v":"Group"}' } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id } });
        const create = async (grant: { principalKind: 'team'; teamId: string } | { principalKind: 'group'; teamGroupId: string }) => {
            const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain',
                metadataLayoutVersion: 1, metadata: '{"v":1}', ownerMetadata: '{"t":"plain","v":{"v":1}}' } });
            await db.sessionGrant.create({ data: { ...grant, sessionId: session.id, createdByAccountId: owner.id, effectiveAt: new Date() } });
            return session.id;
        };
        const throughTeam = { principalKind: 'team', teamId: team.id } as const;
        const teamShared = await create(throughTeam);
        const unfollowed = await create(throughTeam);
        const reminded = await create(throughTeam);
        const groupShared = await create({ principalKind: 'group', teamGroupId: group.id });
        const unfollowedInGroup = await create({ principalKind: 'group', teamGroupId: group.id });
        const all = [teamShared, unfollowed, reminded, groupShared, unfollowedInGroup];
        for (const sessionId of [unfollowed, unfollowedInGroup]) {
            await db.accountSessionFollow.create({ data: { accountId: viewer.id, sessionId, following: false, hasPersistentFollow: true } });
        }
        // The empty row that a consumed one-time reminder leaves is no opt-out.
        await db.accountSessionFollow.create({ data: { accountId: viewer.id, sessionId: reminded, following: false, hasPersistentFollow: false } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const list = async (scope: SessionListScopeV1, saved = false) => {
            const selection = { audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] } };
            const answer = await listSessionsForAccount({ userId: viewer.id, authentication,
                source: { kind: 'query', query: { v: 1, storage: 'active', scope: saved ? 'all_accessible' : scope, includeInactive: true,
                    attention: 'any', ...selection, includeAttention: false,
                    ...(saved ? { membership: { mode: 'filter_or_manual' as const, tagIds: [],
                        filter: { scope, attention: 'any' as const, ...selection } } } : {}) } },
                rowRepresentabilityWhere: {}, timing: createV2SessionListServerTiming({}) });
            return answer?.sessions ?? [];
        };
        const ids = (rows: Awaited<ReturnType<typeof list>>) => rows.map(row => row.id).sort();
        /** Every reader of one row says the same as the list. */
        const expectMyWork = async (label: string, expected: readonly string[], readable: readonly string[] = all) => {
            expect.soft(ids(await list('my_work')), label).toEqual([...expected].sort());
            expect.soft(ids(await list('my_work', true)), `${label}: saved Space`).toEqual([...expected].sort());
            const relevant = (await list('all_accessible')).filter(row => row.viewer?.relevance.relevant);
            expect.soft(ids(relevant), `${label}: list rows`).toEqual([...expected].sort());
            const single = await Promise.all(readable.map(async sessionId =>
                (await loadSessionViewerProjection({ accountId: viewer.id, sessionId, authentication }))?.relevance.relevant ? [sessionId] : []));
            expect.soft(single.flat().sort(), `${label}: single reads`).toEqual([...expected].sort());
            await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
                const response = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch',
                    headers: { 'x-test-user-id': viewer.id, 'x-happier-account-stored-content-protocol': '4' },
                    payload: { sessionIds: [...readable], accessProjectionVersion: 1, includeSnapshot: true, includeTurns: false, includeMessages: false } });
                expect(response.statusCode).toBe(200);
                const batch = SessionReadBatchResponseV1Schema.parse(response.json()).results.flatMap(result =>
                    result.detail?.status === 200 && result.detail.body.session.viewer?.relevance.relevant ? [result.sessionId] : []);
                expect.soft(batch.sort(), `${label}: batch reads`).toEqual([...expected].sort());
            });
            for (const scope of ['following', 'involving_me', 'assigned_to_me'] as const) {
                expect.soft(ids(await list(scope)), `${label}: ${scope}`).toEqual([]);
            }
        };
        const set = (preferences: Partial<typeof off>) => db.account.update({ where: { id: viewer.id }, data: { ...off, ...preferences } });

        await expectMyWork('off', []);
        await set({ sessionAutoFollowAssigned: true, sessionAutoFollowDirect: true });
        await expectMyWork('only other defaults', []);
        await set({ sessionAutoFollowTeam: true });
        await expectMyWork('Team', [teamShared, reminded]);
        await set({ sessionAutoFollowGroup: true });
        await expectMyWork('Group', [groupShared]);
        await set({ sessionAutoFollowTeam: true, sessionAutoFollowGroup: true });
        await expectMyWork('both', [teamShared, reminded, groupShared]);
        // Shared with the Team, the Group and the person, a Session is found on three ways and still stands in the list once, over two pages.
        await db.sessionGrant.create({ data: { principalKind: 'group', teamGroupId: group.id, sessionId: teamShared,
            createdByAccountId: owner.id, effectiveAt: new Date() } });
        await db.sessionGrant.create({ data: { principalKind: 'account', accountId: viewer.id, sessionId: teamShared,
            createdByAccountId: owner.id } });
        const readPage = (cursor?: string) => listSessionsForAccount({ userId: viewer.id, authentication,
            source: { kind: 'query', query: { v: 1, storage: 'active', scope: 'my_work', includeInactive: true, attention: 'any',
                audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, includeAttention: false,
                limit: 2, ...(cursor ? { cursor } : {}) } },
            rowRepresentabilityWhere: {}, timing: createV2SessionListServerTiming({}) });
        const firstPage = await readPage();
        expect(firstPage?.sessions).toHaveLength(2);
        const nextPage = await readPage(firstPage?.nextCursor ?? undefined);
        expect(nextPage?.hasNext).toBe(false);
        expect([...firstPage?.sessions ?? [], ...nextPage?.sessions ?? []].map(row => row.id).sort())
            .toEqual([teamShared, reminded, groupShared].sort());
        await db.sessionGrant.deleteMany({ where: { sessionId: teamShared } });
        await expectMyWork('share withdrawn', [reminded, groupShared], all.filter(id => id !== teamShared));
        await db.teamGroupMembership.deleteMany({ where: { teamGroupId: group.id } });
        await expectMyWork('left the Group', [reminded], [unfollowed, reminded]);
        await set({});
        await expectMyWork('off again', [], [unfollowed, reminded]);
    });

    it.each(['plain', 'e2ee'] as const)('scopes %s Account receiver coverage and reports a pruned frontier', async (encryptionMode) => {
        const binding = encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : {};
        const recipient = await db.account.create({ data: { ...binding, encryptionMode } });
        const publisher = await db.account.create({ data: { encryptionMode: 'plain' } });
        const scope = { accountId: recipient.id, authentication: createPresentUserSessionAccessAuthentication(), ruleId: randomUUID() };
        const create = (accountId: string, pendingBlockedCount = 0) => db.session.create({
            data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: '{"v":1}',
                ownerMetadata: '{"t":"plain","v":{"v":1}}', pendingBlockedCount },
        });
        await create(recipient.id);
        const quietForeign = await create(publisher.id);
        const oldBlocked = await create(publisher.id, 1);
        await create(publisher.id, 1);
        const sharedLater = await create(publisher.id);
        async function grant(sessionId: string, accessLevel: 'view' | 'edit' = 'view') {
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, createdByAccountId: publisher.id,
                accountId: recipient.id, accessLevel } });
        }
        await grant(quietForeign.id);
        await grant(oldBlocked.id, 'edit');
        const opaqueHosted = await create(publisher.id);
        await db.session.update({ where: { id: opaqueHosted.id }, data: { agentState: '{}', agentStateVersion: 1 } });
        await grant(opaqueHosted.id, 'edit');
        const hiddenFinite = await create(publisher.id, 1);
        await db.session.update({ where: { id: hiddenFinite.id }, data: {
            currentStorageState: 'snapshot_complete', materializationPublicationId: randomUUID(),
            materializedThroughSourceAt: 1n, publishedThroughServerSeq: 0, active: true,
        } });
        await grant(hiddenFinite.id);
        const receiver = { kind: 'account' } as const;
        const content = sealSessionFollowRuleContentV1({ writePolicy: admitAccountWritePolicy({ mode: encryptionMode, accountScopedWriteV2At: null }), ruleId: scope.ruleId, receiver, mode: encryptionMode,
            material: encryptionMode === 'e2ee' ? { type: 'legacy', secret: new Uint8Array(32).fill(7) } : null,
            definition: { v: 1, enabled: true, filter: normalizeSessionListFilterV1({ scope: 'all_accessible' }),
                policy: { preset: 'everything' } } });
        const rule = await setAccountFollowRule({ ...scope, mutation: { receiver, expectedVersion: -1, content } });
        if (!rule.ok) throw new Error(rule.error);
        const cursor = rule.value.rule.inception?.accountChangeCursor;
        if (cursor === undefined) throw new Error('Rule did not record its Account Changes inception');
        const offline = await create(publisher.id);
        await grant(offline.id);
        const original = await createSessionMessage({ actorUserId: publisher.id, sessionId: offline.id, inputAdmission: 'transcriptOnly',
            localId: randomUUID(), messageRole: 'agent', content: { t: 'plain', v: { role: 'agent', content: {
                type: 'event', id: randomUUID(), data: { type: 'worker-report', summary: 'while the recipient was closed' },
            } } } });
        expect(original.ok).toBe(true);
        await db.userRelationship.create({ data: { fromUserId: publisher.id, toUserId: recipient.id, status: 'friend' } });
        expect(await inTx(tx => putSessionAccessGrantInTx(tx, {
            actorAccountId: publisher.id, sessionId: sharedLater.id, subject: { kind: 'account', accountId: recipient.id },
            grant: { accessLevel: 'view', canApprovePermissions: false }, authentication: scope.authentication,
        }))).toMatchObject({ ok: true, changed: true });

        const query = { v: 1, storage: 'active', scope: 'all_accessible', includeInactive: true, attention: 'any',
            audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, includeAttention: false,
            accountFollowCandidates: true } as const;
        const read = (scoped = true, page?: { limit: number; cursor?: string }) =>
            listSessionsForAccount({ userId: recipient.id, authentication: scope.authentication,
                source: { kind: 'query', query: { ...query, ...page, accountFollowCandidates: scoped || undefined } },
                rowRepresentabilityWhere: {}, timing: createV2SessionListServerTiming({}) });
        const ordinary = (await read(false))?.sessions;
        expect(ordinary?.map(session => session.id)).toContain(quietForeign.id);
        expect(ordinary?.find(session => session.id === hiddenFinite.id)).toMatchObject({ active: false });
        expect(ordinary?.find(session => session.id === opaqueHosted.id)).toMatchObject({ agentStateDocument: 'redacted' });
        const candidates = (await read())?.sessions.map(session => session.id);
        expect(candidates?.slice().sort()).toEqual([oldBlocked.id, sharedLater.id, offline.id].sort());
        const first = await read(true, { limit: 1 });
        expect(first?.hasNext).toBe(true);
        expect(first?.nextCursor).toBeTruthy();
        const rest = await read(true, { limit: 2, cursor: first?.nextCursor ?? undefined });
        expect(rest?.hasNext).toBe(false);
        expect([...first?.sessions ?? [], ...rest?.sessions ?? []].map(session => session.id)).toEqual(candidates);
        await db.account.update({ where: { id: recipient.id }, data: { changesFloor: cursor + 1 } });
        expect((await read())?.sessions.map(session => session.id)).toContain(quietForeign.id);
    });

    it('uses the same statement budget for one or twelve source ranges of one rule', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const destination = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const scope = { accountId: account.id, authentication: createPresentUserSessionAccessAuthentication(), ruleId: randomUUID() };
        const sources = Array.from({ length: 12 }, () => {
            const id = randomUUID();
            return { id, tag: id, accountId: account.id, encryptionMode: 'plain', metadata: '{}' };
        });
        await db.session.createMany({ data: sources });
        const publish = async (sessionId: string) => {
            const localId = randomUUID();
            const result = await createSessionMessage({ actorUserId: account.id, sessionId, inputAdmission: 'transcriptOnly', localId,
                messageRole: 'agent', content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: localId,
                    data: { type: 'worker-report', summary: 'range budget fixture' } } } } });
            if (!result.ok) throw new Error(result.error);
            return result.message;
        };
        for (const source of sources) await publish(source.id);
        await db.sessionMessage.updateMany({ where: { sessionId: { in: sources.map(source => source.id) } }, data: { createdAt: new Date(0) } });
        const receiver = { kind: 'session' as const, sessionId: destination.id };
        const content = { t: 'plain' as const, v: { v: 1 as const, enabled: true,
            filter: normalizeSessionListFilterV1(), policy: { preset: 'important' as const } } };
        expect(await setAccountFollowRule({ ...scope, mutation: { receiver, content, expectedVersion: -1 } })).toMatchObject({ ok: true });
        for (const source of sources) await publish(source.id);
        // Establish the storage-owned read connection before counting SQL in either arm.
        await listAccountFollowRules({ ...scope, destinationSessionId: destination.id, sourceSessionId: sources[0]!.id });
        const statements = vi.spyOn(databaseQueryDurationHistogram, 'observe');
        const read = async (sourceSessionId?: string) => {
            const before = statements.mock.calls.length;
            const result = await listAccountFollowRules({ ...scope, destinationSessionId: destination.id, sourceSessionId });
            if (!result.ok) throw new Error(result.error);
            expect(result.value.sourceRanges?.status).toBe('available');
            return { ranges: result.value.sourceRanges?.sources, count: statements.mock.calls.length - before };
        };
        try {
            const one = await read(sources[0]!.id);
            const all = await read();
            const expected = (sourceSessionId: string) => ({ sourceSessionId, throughSeq: 2,
                delivered: { transcriptSeq: 1, agentStateVersion: 0, readyEventSeq: 0, turn: null } });
            expect(one.ranges).toEqual([expected(sources[0]!.id)]);
            expect(all.ranges).toHaveLength(12);
            expect(all.ranges).toEqual(expect.arrayContaining(sources.map(source => expected(source.id))));
            expect(one.count).toBeGreaterThan(0);
            expect(all.count).toBe(one.count);
        } finally {
            statements.mockRestore();
        }
    });

    it.each(['own', 'foreign'] as const)('discovers the first missed %s original from Account changes without enrolling sources or replaying precreation history', async placement => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sourceOwner = placement === 'own' ? account : await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await db.session.create({ data: { accountId: sourceOwner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const destination = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const share = async (sessionId: string) => {
            if (placement === 'foreign') await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, createdByAccountId: sourceOwner.id,
                accountId: account.id, accessLevel: 'view' } });
        };
        await share(source.id);
        const authentication = createPresentUserSessionAccessAuthentication();
        const publish = (sessionId: string) => {
            const localId = randomUUID();
            return createSessionMessage({ actorUserId: sourceOwner.id, sessionId,
                inputAdmission: 'transcriptOnly', localId, messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: localId,
                    data: { type: 'worker-report', summary: 'original update' } } } } });
        };
        const old = await publish(source.id);
        expect(old.ok).toBe(true);
        if (!old.ok) throw new Error(old.error);
        // Existing original timestamps are the history boundary; use a strict
        // older row, independently of the clock's millisecond tie granularity.
        await db.sessionMessage.update({ where: { id: old.message.id }, data: { createdAt: new Date(0) } });
        const scope = { accountId: account.id, authentication, ruleId: randomUUID() };
        const receiver = { kind: 'session' as const, sessionId: destination.id };
        const content = { t: 'plain' as const, v: { v: 1 as const, enabled: true,
            filter: normalizeSessionListFilterV1(), policy: { preset: 'important' as const } } };
        const created = await setAccountFollowRule({ ...scope, mutation: { receiver, content, expectedVersion: -1 } });
        expect(created.ok).toBe(true);
        if (!created.ok) throw new Error(created.error);
        expect(created.value.rule.sources).toBeUndefined();
        expect(await db.sessionFollowEdge.count()).toBe(0);
        expect((await publish(source.id)).ok).toBe(true);
        expect((await publish(source.id)).ok).toBe(true);
        const demand = { ...scope, destinationSessionId: destination.id };
        const read = await listAccountFollowRules(demand);
        expect(read).toMatchObject({ ok: true, value: { sourceRanges: { status: 'available', sources: [{
            sourceSessionId: source.id, delivered: { transcriptSeq: 1, agentStateVersion: 0 }, throughSeq: 3,
        }] } } });
        if (!read.ok) throw new Error(read.error);
        const wire = ListSessionFollowRulesResponseV1Schema.parse(read.value);
        const firstRange = wire.sourceRanges?.sources.find(row => row.sourceSessionId === source.id);
        if (!firstRange) throw new Error('Missing first range');
        // The actual current-source reader consumes the committed writer's
        // records after the transport's strict range parser, without a second
        // event classifier or hand-authored semantic occurrence fixture.
        const { readCommittedSessionFollowSourceOccurrence } = await vi.importActual<{
            readCommittedSessionFollowSourceOccurrence: (input: Readonly<Record<string, unknown>>) => unknown;
        }>('../../../../../cli/src/agent/runtime/session/follow/sessionFollowRuleSourceEvidence');
        const originals = await db.sessionMessage.findMany({ where: { sessionId: source.id,
            seq: { gt: firstRange.delivered.transcriptSeq, lte: firstRange.throughSeq } }, orderBy: { seq: 'asc' } });
        expect(originals.map(row => readCommittedSessionFollowSourceOccurrence({ sourceSessionId: source.id,
            serverId: 'home', ownerAccountId: sourceOwner.id, origin: { kind: 'none' }, mode: 'plain', ctx: null,
            row: { id: row.id, seq: row.seq, localId: row.localId, sidechainId: row.sidechainId,
                messageRole: row.messageRole, content: row.content, createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime() },
        }))).toEqual([2, 3].map(seq => expect.objectContaining({ status: 'occurrence', occurrence: expect.objectContaining({
            sourceSessionId: source.id, sourceMessage: expect.objectContaining({ seq }),
            evidence: expect.objectContaining({ event: { kind: 'update_posted' } }),
        }) })));
        await db.session.update({ where: { id: source.id }, data: { archivedAt: new Date() } });
        expect(await listAccountFollowRules(demand)).toMatchObject({ ok: true, value: { sourceRanges: { status: 'unavailable', sources: [] } } });
        await db.session.update({ where: { id: source.id }, data: { archivedAt: null } });
        // A later Session reaches exactly the same change/recovery reader.
        const future = await db.session.create({ data: { accountId: sourceOwner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await share(future.id);
        expect((await publish(future.id)).ok).toBe(true);
        const later = await listAccountFollowRules(demand);
        expect(later).toMatchObject({ ok: true, value: { sourceRanges: { status: 'available', sources: expect.arrayContaining([
            expect.objectContaining({ sourceSessionId: future.id, delivered: expect.objectContaining({ transcriptSeq: 0 }), throughSeq: 1 }),
        ]) } } });
        const exact = await listAccountFollowRules({ ...demand, sourceSessionId: future.id });
        expect(exact).toMatchObject({ ok: true, value: { sourceRanges: { status: 'available', sources: [{
            sourceSessionId: future.id, delivered: { transcriptSeq: 0 }, throughSeq: 1,
        }] } } });
        expect(await getAccountFollowRule(scope)).toEqual({ ok: true, value: { rule: created.value.rule } });
        const edited = await setAccountFollowRule({ ...scope, mutation: { receiver, content: { ...content,
            v: { ...content.v, policy: { preset: 'quiet' } } }, expectedVersion: created.value.rule.version } });
        expect(edited).toMatchObject({ ok: true, value: { rule: { inception: expect.any(Object) } } });
        if (!edited.ok) throw new Error(edited.error);
        expect(edited.value.rule.inception).toEqual(created.value.rule.inception);
        expect(await listAccountFollowRules(demand)).toMatchObject({ ok: true, value: { sourceRanges: { status: 'available', sources: expect.arrayContaining([
            expect.objectContaining({ sourceSessionId: source.id, delivered: expect.objectContaining({ transcriptSeq: 1 }), throughSeq: 3 }),
        ]) } } });
        if (placement === 'foreign') {
            await db.session.update({ where: { id: source.id }, data: { currentStorageState: 'snapshot_complete',
                materializationPublicationId: randomUUID(), materializedThroughSourceAt: 1n, publishedThroughServerSeq: 2 } });
            await db.sessionMessage.updateMany({ where: { sessionId: source.id, seq: 3 }, data: { createdAt: new Date(0) } });
            expect(await listAccountFollowRules({ ...demand, sourceSessionId: source.id })).toMatchObject({
                ok: true, value: { sourceRanges: { status: 'available', sources: [{
                    sourceSessionId: source.id, throughSeq: 2, delivered: { transcriptSeq: 1 },
                }] } },
            });
        }
        expect(await db.sessionFollowEdge.count()).toBe(0);
    });

    it('keeps the inception cursor at the changes floor readable and reports a crossed floor as unavailable', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const destination = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const scope = { accountId: account.id, authentication: createPresentUserSessionAccessAuthentication(), ruleId: randomUUID() };
        const receiver = { kind: 'session' as const, sessionId: destination.id };
        const created = await setAccountFollowRule({ ...scope, mutation: { receiver, expectedVersion: -1,
            content: { t: 'plain', v: { v: 1, enabled: true, filter: normalizeSessionListFilterV1(), policy: { preset: 'important' } } } } });
        if (!created.ok) throw new Error(created.error);
        const cursor = created.value.rule.inception?.accountChangeCursor;
        if (cursor === undefined) throw new Error('Missing server-owned inception cursor');
        const localId = randomUUID();
        expect(await createSessionMessage({ actorUserId: account.id, sessionId: source.id, inputAdmission: 'transcriptOnly',
            localId, messageRole: 'agent', content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: localId,
                data: { type: 'worker-report', summary: 'After rule creation' } } } } })).toMatchObject({ ok: true });
        const demand = { ...scope, destinationSessionId: destination.id };
        await db.account.update({ where: { id: account.id }, data: { changesFloor: cursor } });
        expect(await listAccountFollowRules(demand)).toMatchObject({ ok: true, value: { sourceRanges: {
            status: 'available', sources: [expect.objectContaining({ sourceSessionId: source.id, throughSeq: 1 })],
        } } });
        // Coalesced source rows can remain after older changes were pruned;
        // their presence must never turn incomplete discovery into a complete census.
        await db.account.update({ where: { id: account.id }, data: { changesFloor: cursor + 1 } });
        expect(await listAccountFollowRules(demand)).toMatchObject({ ok: true, value: { sourceRanges: { status: 'unavailable' } } });
        expect(await getAccountFollowRule(scope)).toEqual({ ok: true, value: { rule: created.value.rule } });
        expect(await db.sessionFollowEdge.count()).toBe(0);
    });

    it('uses the owning retained KV creation time when inception was not yet carried and preserves accepted progress on edit', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const destination = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const source = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const scope = { accountId: account.id, authentication: createPresentUserSessionAccessAuthentication(), ruleId: randomUUID() };
        const receiver = { kind: 'session' as const, sessionId: destination.id };
        const content = { t: 'plain' as const, v: { v: 1 as const, enabled: true,
            filter: normalizeSessionListFilterV1(), policy: { preset: 'important' as const } } };
        const sources = [{ sourceSessionId: source.id, delivered: { transcriptSeq: 7, readyEventSeq: 0, agentStateVersion: 2, turn: null } }];
        const encoded = encodeAccountScopedKvJson({ version: 0, receiver, content, sources });
        if (encoded === null) throw new Error('Expected encoded rule fixture');
        await db.userKVStore.create({ data: { accountId: account.id, key: buildSessionFollowRulePhysicalKeyV1(scope.ruleId),
            version: 4, createdAt: new Date(50), value: decodeBase64(encoded) } });
        const read = await getAccountFollowRule(scope);
        expect(read).toMatchObject({ ok: true, value: { rule: { inception: { createdAt: 50 }, sources } } });
        const demand = { ...scope, destinationSessionId: destination.id };
        expect(await listAccountFollowRules(demand)).toMatchObject({ ok: true, value: { sourceRanges: { status: 'available' } } });
        await db.account.update({ where: { id: account.id }, data: { changesFloor: 1 } });
        expect(await listAccountFollowRules(demand)).toMatchObject({ ok: true, value: { sourceRanges: { status: 'unavailable' } } });
        const edited = await setAccountFollowRule({ ...scope, mutation: { receiver, content, expectedVersion: 0 } });
        expect(edited).toMatchObject({ ok: true, value: { rule: { version: 1, inception: { createdAt: 50 }, sources } } });
    });

    it('requires full Account authority even when a signed transport retains a restricted grant', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const scope = { accountId: account.id, authentication: createPresentUserSessionAccessAuthentication(), ruleId: randomUUID() };
        const [source, destination] = await Promise.all([0, 1].map(() => db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } })));
        const receiver = { kind: 'session' as const, sessionId: destination.id };
        const content = { t: 'plain' as const, v: { v: 1 as const, enabled: true,
            filter: normalizeSessionListFilterV1(), policy: { preset: 'important' as const } } };
        const created = await setAccountFollowRule({ ...scope, mutation: { receiver, content, expectedVersion: -1 } });
        expect(created.ok).toBe(true);
        if (!created.ok) throw new Error(created.error);
        const delivered = { transcriptSeq: 7, readyEventSeq: 0, agentStateVersion: 2, turn: null };
        expect(await inTx(async tx => {
            const admission = await readSessionFollowRuleProgressInTx(tx, { accountId: account.id,
                rule: { ruleId: scope.ruleId, ruleVersion: created.value.rule.version },
                sourceSessionId: source.id, destinationSessionId: destination.id });
            return admission !== null && await writeSessionFollowRuleProgressInTx(tx, admission, delivered);
        })).toBe(true);
        // This is the authenticated credential boundary, not a substitute for
        // the private reader or grant predicate exercised beneath it.
        const authentication = { ...scope.authentication, authority: 'account_automation' as const,
            apiTokenGrant: { ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ['follow.get', 'follow.list', 'follow.set', 'follow.remove'] } } };
        const restricted = { ...scope, authentication };
        const denied = { ok: false, error: 'credential_scope_denied' };
        expect(await getAccountFollowRule(restricted)).toEqual(denied);
        expect(await listAccountFollowRules(restricted)).toEqual(denied);
        expect(await setAccountFollowRule({ ...restricted, mutation: { receiver, content, expectedVersion: created.value.rule.version } })).toEqual(denied);
        expect(await removeAccountFollowRule({ ...restricted, receiver, expectedVersion: created.value.rule.version })).toEqual(denied);
        const foreign = { ...scope, accountId: (await db.account.create({ data: { encryptionMode: 'plain' } })).id };
        expect(await getAccountFollowRule(foreign)).toEqual({ ok: true, value: { rule: null } });
        expect(await listAccountFollowRules(foreign)).toEqual({ ok: true, value: { rules: [], encryptionMode: 'plain' } });
        const expected = { ...created.value.rule, sources: [{ sourceSessionId: source.id, delivered }] };
        expect(await getAccountFollowRule({ ...scope, authentication: { ...authentication, apiTokenGrant: API_TOKEN_FULL_GRANT_V1 } }))
            .toEqual({ ok: true, value: { rule: expected } });
        expect(await listAccountFollowRules(scope)).toEqual({ ok: true, value: { rules: [expected], encryptionMode: 'plain' } });
    });

    it('refuses progress without publishing when its existing rule loses the physical revision CAS', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const scope = { accountId: account.id, authentication: createPresentUserSessionAccessAuthentication(), ruleId: randomUUID() };
        const created = await setAccountFollowRule({ ...scope, mutation: {
            receiver: { kind: 'account' }, expectedVersion: -1,
            content: { t: 'plain', v: { v: 1, enabled: true, filter: normalizeSessionListFilterV1(), policy: { preset: 'important' } } },
        } });
        if (!created.ok) throw new Error(created.error);
        const before = await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } });
        const changed = await inTx(async tx => {
            const admission = await readSessionFollowRuleProgressInTx(tx, { accountId: account.id,
                rule: { ruleId: scope.ruleId, ruleVersion: created.value.rule.version }, sourceSessionId: source.id });
            if (!admission) throw new Error('Expected current rule progress');
            // The persistent DB boundary reports a refused existing-row CAS;
            // Account admission, rule validation and publication remain real.
            const rows = new Proxy(tx.userKVStore, { get(target, key, receiver) {
                return key === 'updateMany' ? async () => ({ count: 0 }) : Reflect.get(target, key, receiver);
            } });
            const losingTx = new Proxy(tx, { get(target, key, receiver) {
                return key === 'userKVStore' ? rows : Reflect.get(target, key, receiver);
            } });
            return writeSessionFollowRuleProgressInTx(losingTx, admission,
                { transcriptSeq: 1, readyEventSeq: 0, agentStateVersion: 0, turn: null });
        });
        expect(changed).toBe(false);
        expect(await getAccountFollowRule(scope)).toEqual({ ok: true, value: { rule: created.value.rule } });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).toEqual(before);
    });

    it('restores only the acknowledged deletion and refuses stale Undo after a later edit', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            metadata: '{}', encryptionMode: 'plain' } });
        const scope = { accountId: account.id, authentication: createPresentUserSessionAccessAuthentication(), ruleId: randomUUID() };
        const receiver = { kind: 'session' as const, sessionId: session.id };
        const content = { t: 'plain' as const, v: { v: 1 as const, enabled: true,
            filter: normalizeSessionListFilterV1({ homeServerIds: ['home'], startedBy: ['you'], scope: 'all_accessible' }),
            policy: { preset: 'important' as const } } };
        const created = await setAccountFollowRule({ ...scope, mutation: { receiver, content, expectedVersion: -1 } });
        expect(created.ok).toBe(true);
        if (!created.ok) throw new Error(created.error);
        const stopped = await removeAccountFollowRule({ ...scope, receiver, expectedVersion: created.value.rule.version });
        expect(stopped.ok).toBe(true);
        if (!stopped.ok) throw new Error(stopped.error);
        expect(await getAccountFollowRule(scope)).toEqual({ ok: true, value: { rule: null } });

        const restored = await setAccountFollowRule({ ...scope,
            mutation: { receiver, content, expectedVersion: stopped.value.version } });
        expect(restored.ok).toBe(true);
        if (!restored.ok) throw new Error(restored.error);
        expect(restored.value.rule).toMatchObject({ ruleId: scope.ruleId, receiver, content });
        const edited = await setAccountFollowRule({ ...scope, mutation: { receiver,
            content: { ...content, v: { ...content.v, enabled: false } }, expectedVersion: restored.value.rule.version } });
        expect(edited.ok).toBe(true);
        if (!edited.ok) throw new Error(edited.error);
        expect(await setAccountFollowRule({ ...scope,
            mutation: { receiver, content, expectedVersion: stopped.value.version } }))
            .toEqual({ ok: false, error: 'version_conflict' });
        expect(await getAccountFollowRule(scope)).toEqual({ ok: true, value: { rule: edited.value.rule } });
    });
    it.each(['set', 'remove'] as const)('returns version_conflict after a late physical rule CAS refusal during %s', async operation => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const scope = { accountId: account.id, authentication: createPresentUserSessionAccessAuthentication(), ruleId: randomUUID() };
        const receiver = { kind: 'account' as const };
        const content = { t: 'plain' as const, v: { v: 1 as const, enabled: true,
            filter: normalizeSessionListFilterV1(), policy: { preset: 'important' as const } } };
        const created = await setAccountFollowRule({ ...scope, mutation: { receiver, content, expectedVersion: -1 } });
        if (!created.ok) throw new Error(created.error);
        const before = await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } });
        const transact = db.$transaction;
        const physicalKey = buildSessionFollowRulePhysicalKeyV1(scope.ruleId);
        // Instrument only the persistent transaction transport: all admission,
        // validation and publication logic executes against the real SQLite DB.
        const transport = async (work: (tx: Tx) => Promise<unknown>, options?: Parameters<typeof db.$transaction>[1]) => transact(async tx => {
            const rows = new Proxy(tx.userKVStore, { get(target, key, receiver) {
                if (key !== 'updateMany') return Reflect.get(target, key, receiver);
                return (input: Parameters<Tx['userKVStore']['updateMany']>[0]) => input?.where?.key === physicalKey
                    ? Promise.resolve({ count: 0 }) : target.updateMany(input);
            } });
            return work(new Proxy(tx, { get(target, key, receiver) {
                return key === 'userKVStore' ? rows : Reflect.get(target, key, receiver);
            } }));
        }, options);
        // Prisma exposes array and callback overloads; this test intercepts only
        // the interactive callback boundary used by the public service.
        db.$transaction = transport as typeof db.$transaction;
        try {
            const result = operation === 'set'
                ? await setAccountFollowRule({ ...scope, mutation: { receiver, content: { ...content, v: { ...content.v, enabled: false } },
                    expectedVersion: created.value.rule.version } })
                : await removeAccountFollowRule({ ...scope, receiver, expectedVersion: created.value.rule.version });
            expect(result).toEqual({ ok: false, error: 'version_conflict' });
        } finally {
            db.$transaction = transact;
        }
        expect(await getAccountFollowRule(scope)).toEqual({ ok: true, value: { rule: created.value.rule } });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).toEqual(before);
    });
    it('preserves the creation-preferences refusal code when its physical revision CAS loses', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        await inTx(tx => updateAccountFollowCreationPreferencesInTx(tx, { accountId: account.id, patch: { managerPolicy: { preset: 'quiet' } } }));
        await expect(inTx(async tx => {
            // The real persistent boundary refuses the write; the owning
            // preference merge and KV validation remain unmocked.
            const rows = new Proxy(tx.userKVStore, { get(target, key, receiver) {
                return key === 'updateMany' ? async () => ({ count: 0 }) : Reflect.get(target, key, receiver);
            } });
            const losingTx = new Proxy(tx, { get(target, key, receiver) {
                return key === 'userKVStore' ? rows : Reflect.get(target, key, receiver);
            } });
            return updateAccountFollowCreationPreferencesInTx(losingTx, { accountId: account.id, patch: { managerPolicy: { preset: 'important' } } });
        })).rejects.toMatchObject({ code: 'follow_preferences_unavailable' });
    });
});

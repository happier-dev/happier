import * as React from 'react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { SessionListQueryResponseV1Schema } from '@happier-dev/protocol/sessions/listing/response';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '../../../../server/sources/testkit/accountEncryption';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerSessionFilteredListingRoute } from '../../../../server/sources/app/api/routes/session/registerSessionFilteredListingRoute';
import { registerSessionFollowRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionFollowRoutes';
import { db } from '../../../../server/sources/storage/db';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { ACTIVITY_PERSONAL_SESSION_QUERY, ActivityPersonalSessionMembershipProvider, useActivityPersonalSessionMembership } = await import('./activityPersonalSessionMembership');
const { buildInboxSessionPresentation } = await import('../presentation/buildInboxSessionPresentation');
const { useActivityOverview, useActivityOverviewSummary } = await import('./useActivityOverview');
const { getStorage } = await import('@/sync/domains/state/storage');
const initialStorage = getStorage().getState();
let database: LightSqliteHarness;

beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-default-follow-activity-', env: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_SHARING__SESSION__ENABLED: '1',
        HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        HAPPIER_FEATURE_SESSIONS_FILTERED_LISTING__ENABLED: '1',
        HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: '1',
    } });
}, 180_000);
afterAll(async () => {
    await standardCleanup();
    await homes.reset();
    getStorage().setState(initialStorage, true);
    await database?.close();
});

it('admits unread built-in Follow through the narrowed Home query into Inbox and Updates', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const recipient = await db.account.create({ data: {
        encryptionMode: 'e2ee', ...createSignedAccountContentBinding(),
        sessionAutoFollowAssigned: false, sessionAutoFollowDirect: false,
        sessionAutoFollowTeam: true, sessionAutoFollowGroup: false,
    } });
    const team = await db.team.create({ data: { name: 'Activity Team' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
    const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: recipient.id, role: 'member' } });
    const group = await db.teamGroup.create({ data: { teamId: team.id, name: JSON.stringify({ t: 'plain', v: 'Activity group' }) } });
    await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id } });

    const now = new Date();
    const sessionData = { accountId: owner.id, encryptionMode: 'plain', currentStorageState: 'hosted', seq: 2,
        latestTurnStatus: 'completed', latestTurnId: 'finished-turn', latestTurnStatusObservedAt: BigInt(now.getTime()),
        latestReadyEventSeq: 2, latestReadyEventAt: now, metadataLayoutVersion: 1, metadata: '{"v":1}',
        ownerMetadata: '{"t":"plain","v":{"v":1}}' } as const;
    const cases = { assigned: 'default-assigned', direct: 'default-direct', team: 'default-team', group: 'default-group' };
    await db.session.createMany({ data: [
        ...Object.values(cases).map(id => ({ ...sessionData, id, tag: id })),
        { ...sessionData, id: 'outside-team', tag: 'outside-team' },
        ...Array.from({ length: 1_001 }, (_, index) => {
            const id = 'unrelated-readable-' + index;
            return { ...sessionData, id, tag: id };
        }),
    ] });
    await db.session.update({ where: { id: cases.assigned }, data: { responsibleAccountId: recipient.id } });
    // The unrelated Sessions are direct shares too, so this one leads its page.
    await db.session.update({ where: { id: cases.direct }, data: { meaningfulActivityAt: new Date(now.getTime() + 60_000) } });
    const otherTeam = await db.team.create({ data: { name: 'Outside Team' } });
    await db.teamMembership.create({ data: { teamId: otherTeam.id, accountId: owner.id, role: 'owner' } });
    const accountGrant = { principalKind: 'account', accountId: recipient.id, createdByAccountId: owner.id } as const;
    await db.sessionGrant.createMany({ data: [
        { ...accountGrant, sessionId: cases.assigned },
        { ...accountGrant, sessionId: cases.direct },
        { principalKind: 'team', teamId: team.id, sessionId: cases.team, createdByAccountId: owner.id, effectiveAt: now },
        { principalKind: 'group', teamGroupId: group.id, sessionId: cases.group, createdByAccountId: owner.id, effectiveAt: now },
        { principalKind: 'team', teamId: otherTeam.id, sessionId: 'outside-team', createdByAccountId: owner.id, effectiveAt: now },
        ...Array.from({ length: 1_001 }, (_, index) => ({ ...accountGrant, sessionId: 'unrelated-readable-' + index })),
    ] });
    await db.accountSessionReadState.create({ data: {
        accountId: recipient.id, sessionId: cases.team, lastViewedSessionSeq: 1, unreadSince: now,
    } });
    expect(await db.accountSessionFollow.count({ where: { accountId: recipient.id } })).toBe(0);

    const app = createAuthenticatedTestApp();
    registerSessionFilteredListingRoute(app);
    registerSessionFollowRoutes(app);
    await app.ready();
    const serverUrl = 'https://activity-default-follow.test';
    const credentials = { token: createAccountTokenForTests(recipient.id, { currentAccount: true }),
        secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    try {
        const serverId = await homes.addHome({ name: 'Encrypted Home', serverUrl, accountId: recipient.id,
            currentAccount: true, accountEncryptionMode: 'e2ee' });
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sessions.filteredListing', true)).toBe(true);
        expect(tryWriteServerEnabledBitInPlace(features, 'sessions.following', true)).toBe(true);
        Object.assign(features.features.sessions.filteredListing, { accountFollowCandidatesVersion: 1 });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
        const emptySessionPage = { sessions: [], hasNext: false, nextCursor: null };
        homes.answer(serverId, '/v2/sessions', { body: emptySessionPage });
        homes.answer(serverId, '/v2/sessions/active', { body: emptySessionPage });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });

        const inject = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: string, headers?: Headers) => app.inject({
            method, url, headers: {
                ...(headers ? Object.fromEntries(headers) : buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION)),
                'x-test-user-id': recipient.id,
                ...(payload ? { 'content-type': 'application/json' } : {}) },
            ...(payload ? { payload } : {}),
        });
        const candidatePages: string[][] = [];
        const progressRequests: string[] = [];
        connection = await restoreServerAccountForTest({ serverUrl, accountId: recipient.id, credentials,
            configureSocket: configureConnectedServerSocketBoundary,
            request: async (url, init) => {
                const incoming = new URL(String(url));
                const { pathname } = incoming;
                if (pathname.startsWith('/v2/') && pathname.includes('follow') && init?.method === 'POST') progressRequests.push(pathname);
                if (pathname === '/v2/sessions/query' || pathname === '/v2/account/session-follow-preferences'
                    || pathname === '/v2/account/session-follow-rules' || pathname === '/v2/account/session-delivery-mutes') {
                    const payload = typeof init?.body === 'string' ? init.body : undefined;
                    const response = await inject(init?.method === 'POST' ? 'POST' : 'GET', pathname + incoming.search, payload,
                        new Headers(init?.headers));
                    if (pathname === '/v2/sessions/query' && payload && JSON.parse(payload).accountFollowCandidates) {
                        expect(response.statusCode, response.body).toBe(200);
                        candidatePages.push(SessionListQueryResponseV1Schema.parse(response.json()).sessions.map(row => row.id));
                    }
                    return new Response(response.statusCode === 304 ? null : response.body, {
                        status: response.statusCode, headers: { 'content-type': 'application/json' },
                    });
                }
                return homes.request(url, init);
            },
        });
        await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
        const mount = () => renderHook(() => ({
            membership: useActivityPersonalSessionMembership(),
            overview: useActivityOverview().overview,
            summary: useActivityOverviewSummary(),
        }), { wrapper: ({ children }) => (
            <ActivityPersonalSessionMembershipProvider enabled receiverBackgroundReady>{children}</ActivityPersonalSessionMembershipProvider>
        ) });
        const screen = await mount();
        await vi.waitFor(() => expect(screen.getCurrent().membership.followRulesByServerId?.[serverId]).toMatchObject({
            status: 'ready', defaultPreferences: { assigned: false, direct: false, team: true, group: false },
        }));

        const query = JSON.stringify({ ...ACTIVITY_PERSONAL_SESSION_QUERY, scope: 'all_accessible',
            includeAttention: false, accountFollowCandidates: true });
        const queryIds = async () => {
            const response = await inject('POST', '/v2/sessions/query', query);
            expect(response.statusCode, response.body).toBe(200);
            return SessionListQueryResponseV1Schema.parse(response.json()).sessions.map(row => row.id);
        };
        expect.soft(await queryIds()).toEqual([cases.team]);
        await vi.waitFor(() => expect(screen.getCurrent().membership.ruleSessionMembershipByServerId?.[serverId]).toEqual([cases.team]));
        expect(candidatePages).toEqual([[cases.team]]);
        expect(progressRequests).toEqual([]);
        const assertUpdates = () => {
            const { overview, summary } = screen.getCurrent();
            expect(buildInboxSessionPresentation({ overview }).readySessions.map(row => row.sessionId)).toContain(cases.team);
            expect(summary.inboxContentCount).toBe(1);
        };
        await vi.waitFor(assertUpdates);
        await screen.unmount();
        const reopened = await mount();
        await vi.waitFor(() => expect(reopened.getCurrent().summary.inboxContentCount).toBe(1));
        await reopened.unmount();

        for (const trigger of ['assigned', 'direct', 'group'] as const) {
            const preferences = { assigned: false, direct: false, team: false, group: false, [trigger]: true };
            const response = await inject('PUT', '/v2/account/session-follow-preferences', JSON.stringify(preferences));
            expect(response.statusCode, response.body).toBe(200);
            const ids = await queryIds();
            expect(ids).toContain(cases[trigger]);
            if (trigger !== 'direct') expect(ids).toEqual([cases[trigger]]);
            expect(ids).not.toContain('outside-team');
            expect(ids).not.toContain(cases.team);
        }
    } finally {
        await connection?.dispose();
        await app.close();
    }
}, 30_000);

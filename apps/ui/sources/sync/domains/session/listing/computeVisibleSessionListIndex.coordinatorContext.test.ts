import { describe, expect, it } from 'vitest';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { computeVisibleSessionListProjection } from './computeVisibleSessionListIndex';

describe('coordinator query context', () => {
    it.each(['work', 'space'] as const)('nests server-admitted workers under coordinators without rechecking query membership (%s)', (surface) => {
        const rows = new Map([
            ['lead', createSessionListRenderableSessionFixture({ id: 'lead', ownerAccountId: 'me',
                managedSessions: { total: 2, working: 2, needsYou: 0, stalled: 0, finished: 0, attentionPrimary: null }, receivedRuleCount: 0 })],
            ...['first', 'second'].map(id => [id, createSessionListRenderableSessionFixture({ id, ownerAccountId: 'me',
                manager: { sessionId: 'lead' }, managedSessions: null, receivedRuleCount: 0 })] as const),
        ]);
        const params = { source: [...rows.keys()].map(sessionId => ({ type: 'session' as const, serverId: 'home', sessionId })),
            resolveSessionRow: (_home: string | null | undefined, id: string) => rows.get(id) ?? null,
            viewerAccountIdByServerId: new Map([['home', 'me']]), hideInactiveSessions: false,
            pinnedSessionKeysV1: [], sessionListGroupOrderV1: {}, nowMs: 20,
            sessionListAttentionPlacementV1: 'inPlace' as const,
            presentation: { enabled: false, presentation: 'grouped' as const },
            workFilter: normalizeSessionListFilterV1({ scope: 'all_accessible', homeServerIds: ['home'],
                startedBy: ['you', 'other_account', 'triggers', 'agents'], ...(surface === 'work' ? { coordinator: 'coordinator' as const } : {}) }),
            ...(surface === 'space' ? { spaceMembership: {
                filter: normalizeSessionListFilterV1({ scope: 'all_accessible', homeServerIds: ['home'],
                    startedBy: ['you', 'other_account', 'triggers', 'agents'], coordinator: 'coordinator' }),
                membership: { mode: 'filter_or_manual' as const, tags: [] },
            } } : {}) };
        const result = computeVisibleSessionListProjection(params);
        expect(result.items?.filter(item => item.type === 'session').map(item => ({
            id: item.sessionId, depth: item.reportsDepth ?? 0,
        }))).toEqual([{ id: 'lead', depth: 0 }, { id: 'first', depth: 1 }, { id: 'second', depth: 1 }]);
        expect(result.filterResult.matchedCount).toBe(3);
    });

    describe('Agent-started members under the default filter', () => {
        type Row = ReturnType<typeof createSessionListRenderableSessionFixture>;
        const agentStarted = { kind: 'session' as const };
        const project = (rows: readonly Row[], options: Partial<Parameters<typeof computeVisibleSessionListProjection>[0]> = {}) => {
            const byId = new Map(rows.map(row => [row.id, row]));
            const result = computeVisibleSessionListProjection({
                source: rows.map(row => ({ type: 'session' as const, serverId: 'home', sessionId: row.id })),
                resolveSessionRow: (_home, id) => byId.get(id) ?? null,
                viewerAccountIdByServerId: new Map([['home', 'me']]), hideInactiveSessions: false,
                pinnedSessionKeysV1: [], sessionListGroupOrderV1: {}, nowMs: 20, sessionListAttentionPlacementV1: 'inPlace',
                presentation: { enabled: false, presentation: 'grouped' },
                workFilter: normalizeSessionListFilterV1({ scope: 'all_accessible', homeServerIds: ['home'] }), ...options });
            return { ...result, sessions: result.items!.flatMap(item => item.type === 'session' ? [item] : []) };
        };
        const row = (id: string, overrides: Partial<Row> = {}) => createSessionListRenderableSessionFixture({
            id, ownerAccountId: 'me', origin: { kind: 'none' }, ...overrides });
        const member = (id: string, lead: string, overrides: Partial<Row> = {}) =>
            row(id, { origin: agentStarted, manager: { sessionId: lead }, ...overrides });
        const places = (items: ReturnType<typeof project>['sessions']) => items.map(item => [item.sessionId, item.reportsDepth ?? 0]);

        it('follow the lead that is shown, folded by default, and stay out of sight without one', () => {
            const result = project([member('grandchild', 'member'), member('member', 'lead'), row('lead'),
                member('elsewhere', 'not-listed'), row('alone', { origin: agentStarted })]);
            expect(places(result.sessions)).toEqual([['lead', 0], ['member', 1], ['grandchild', 2]]);
            expect(result.sessions[0]).toMatchObject({ reportsParent: true, reportsDefaultCollapsed: true });
            // They stand for their lead: what the filter matched is still the one Session it asks for.
            expect(result.filterResult.matchedCount).toBe(1);
        });

        it('leave with a lead the list hides', () => {
            const result = project([row('lead', { active: false }), member('member', 'lead', { active: true })], { hideInactiveSessions: true });
            expect(result.sessions).toEqual([]);
        });

        it('keep the place a person pinned them to', () => {
            const result = project([row('lead'), member('member', 'lead')], { pinnedSessionKeysV1: ['home:member'] });
            expect(result.sessions.map(item => [item.sessionId, item.groupKind === 'pinned', item.reportsDepth ?? 0]))
                .toEqual([['member', true, 0], ['lead', false, 0]]);
        });

        it('ask for the person once beside their place under the lead', () => {
            const result = project([row('lead'), member('member', 'lead', { active: true, presence: 'online', activeAt: 20,
                canApprovePermissions: true, hasPendingPermissionRequests: true })],
            { sessionListAttentionPlacementV1: 'both', attentionPlacement: { mode: 'global' } });
            expect(result.sessions.map(item => [item.sessionId, item.occurrenceRole ?? 'base', item.reportsDepth ?? 0]))
                .toEqual([['member', 'needsYou', 0], ['lead', 'base', 0], ['member', 'base', 1]]);
            expect(result.items!.find(item => item.type === 'header' && item.headerKind === 'attention')).toMatchObject({ eligibleCount: 1 });
        });

        it('do not count as asking from outside the space while they stand in it', () => {
            const result = project([row('lead'), member('member', 'lead', { active: true, presence: 'online', activeAt: 20,
                canApprovePermissions: true, hasPendingPermissionRequests: true })], { includeNeedsYouEverywhere: true });
            expect(result.filterResult.attentionSupplementCount).toBe(0);
            expect(places(result.sessions)).toEqual([['lead', 0], ['member', 1]]);
        });
    });
});

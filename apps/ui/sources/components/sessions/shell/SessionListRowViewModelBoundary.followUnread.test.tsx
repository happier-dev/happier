import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { SessionViewerProjectionV1 } from '@happier-dev/protocol/sessions/personal/viewer';

import { act, createSessionAccessFixture, createSessionListRenderableSessionFixture, createSessionViewerFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';

const unreadById = new Map<string, boolean>();
const rendersById = new Map<string, number>();
vi.mock('./sessionListSessionItem', () => ({
    SessionListSessionItem: React.memo(function ShownRow(props: { item: { sessionId: string }; rowViewModel: { hasUnreadMessages: boolean } }) {
        unreadById.set(props.item.sessionId, props.rowViewModel.hasUnreadMessages);
        rendersById.set(props.item.sessionId, (rendersById.get(props.item.sessionId) ?? 0) + 1);
        return null;
    }),
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { storage } = await import('@/sync/domains/state/storageStore');
const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const { ActivityPersonalSessionMembershipProvider, useActivityFollowRulesByServerId } = await import('@/activity/source/activityPersonalSessionMembership');
const ruleMatching = await import('@/activity/source/readActivitySessionRulePolicies');
const { SessionListSurfaceDataActiveProvider } = await import('./surface/sessionListSurfaceDataActive');
const { SessionListRowViewModelBoundary } = await import('./SessionListRowViewModelBoundary');
const initialState = storage.getState();

type BoundaryProps = React.ComponentProps<typeof SessionListRowViewModelBoundary>;
const NOOP = () => {};
const ROW_PROPS = {
    agentSwitchingEnabled: false, allKnownTags: [], attentionStandingEnabled: false, defaultStanding: false, standingOverride: undefined,
    compact: false, compactMinimal: false, currentUserId: null, dragEnabled: false, isBeingDragged: false, isDragActive: false, draftScope: null,
    unscopedSelectionIsUnique: true, nativeContextMenuOpen: false, onDragStart: NOOP, onDropResult: NOOP, onNativeContextMenuOpenChangeSessionKey: null,
    onRegisterTreeRowBounds: NOOP, onSetTagsSessionKey: null, onTogglePinnedSessionKey: null, onUnregisterTreeRowBounds: NOOP,
    // Boundary-only props: this test draws no drag overlay and no viewport animation.
    overlayShared: {} as unknown as BoundaryProps['overlayShared'],
    rowViewport: { subscribe: () => NOOP, isSubscribed: () => true } as unknown as BoundaryProps['rowViewport'],
    resolveDropResult: (() => ({ kind: 'none' })) as unknown as BoundaryProps['resolveDropResult'],
    pinnedByKey: false, reachableSessionDisplay: undefined, rowHeight: 64, selectedSessionId: null, rowTags: [], showPinnedServerBadge: false,
    showServerBadge: false, tagsEnabled: false,
} satisfies Partial<BoundaryProps>;

afterEach(async () => {
    await standardCleanup();
    storage.setState(initialState, true);
    await home.reset();
    vi.restoreAllMocks();
});

it('shows a responsible person who only follows by default what is unread, and works for the changed row alone', async () => {
    const accountId = 'responsible-person';
    const serverUrl = 'https://list-default-follow.test';
    const serverId = await home.addHome({ name: 'Default Follow Home', serverUrl, accountId, currentAccount: true, followingEnabled: true });
    const noSessions = { sessions: [], hasNext: false, nextCursor: null };
    home.answer(serverId, '/v2/sessions', { body: noSessions });
    home.answer(serverId, '/v2/sessions/active', { body: noSessions });
    home.answer(serverId, '/v2/sessions/query', { body: { ...noSessions, attentionHasNext: false, attentionNextCursor: null } });
    home.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [] } });
    home.answer(serverId, '/v2/account/session-follow-preferences', { body: { assigned: true, direct: false, team: false, group: false } });
    home.answer(serverId, '/v2/account/session-delivery-mutes', { body: { scopes: [] } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: home.request });

    const row = (id: string, input: Readonly<{ assigned: boolean; unfollowed?: boolean; finished?: boolean; readState: SessionViewerProjectionV1['readState'] }>) =>
        createSessionListRenderableSessionFixture({
            id, serverId, owner: 'other-person', access: createSessionAccessFixture('edit'), encryptionMode: 'plain', seq: 2,
            ...(input.finished ? { latestTurnStatus: 'completed', latestReadyEventSeq: 2 } : {}),
            viewer: createSessionViewerFixture({ readState: input.readState, follow: {
                follows: false, notificationLevel: input.unfollowed ? 'none' : null,
                defaultRelationships: { assigned: input.assigned, direct: false, team: false, group: false } } }),
        });
    const read = { state: 'tracking', lastViewedSessionSeq: 2, unreadSince: null } as const;
    const unread = { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: 950 } as const;
    const quietIds = Array.from({ length: 300 }, (_, index) => `read-${index}`);
    const rows = Object.fromEntries([
        row('arrived', { assigned: true, readState: unread }),
        row('marked-after-finish', { assigned: true, finished: true, readState: unread }),
        row('unfollowed', { assigned: true, unfollowed: true, readState: unread }),
        row('only-shared', { assigned: false, readState: unread }),
        ...quietIds.map(id => row(id, { assigned: true, readState: read })),
    ].map(session => [session.id, session]));
    const publish = (next: typeof rows) => storage.setState(state => ({
        sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [serverId]: { ...state.sessionListRowsByServerId[serverId], ...next } } }));
    let choices: ReturnType<typeof useActivityFollowRulesByServerId>;
    function Choices() { choices = useActivityFollowRulesByServerId(); return null; }
    try {
        await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
        publish(rows);
        const items = Object.keys(rows).map(sessionId => ({ type: 'session', sessionId, serverId, groupKey: 'active', groupKind: 'status', pinned: false,
        }) satisfies Partial<Extract<SessionListIndexItem, { type: 'session' }>> as Extract<SessionListIndexItem, { type: 'session' }>);
        const matching = vi.spyOn(ruleMatching, 'readActivitySessionRuleMatches');
        const screen = await renderScreen(<ActivityPersonalSessionMembershipProvider enabled>
            <Choices />
            <SessionListSurfaceDataActiveProvider dataActive={true}>
                {items.map(item => <SessionListRowViewModelBoundary key={item.sessionId} {...ROW_PROPS} item={item} treeRowId={item.sessionId} />)}
            </SessionListSurfaceDataActiveProvider>
        </ActivityPersonalSessionMembershipProvider>);
        await vi.waitFor(() => expect(choices?.[serverId]?.status).toBe('ready'));
        expect(Object.fromEntries(['arrived', 'marked-after-finish', 'unfollowed', 'only-shared', 'read-0'].map(id => [id, unreadById.get(id)])))
            .toEqual({ arrived: true, 'marked-after-finish': true, unfollowed: false, 'only-shared': false, 'read-0': false });

        matching.mockClear();
        rendersById.clear();
        await act(async () => publish({ 'read-7': row('read-7', { assigned: true, readState: unread }) }));
        expect(unreadById.get('read-7')).toBe(true);
        expect({ matched: matching.mock.calls.length, rendered: Object.fromEntries(rendersById) }).toEqual({ matched: 1, rendered: { 'read-7': 1 } });
        await screen.unmount();
    } finally {
        await connection.dispose();
    }
});

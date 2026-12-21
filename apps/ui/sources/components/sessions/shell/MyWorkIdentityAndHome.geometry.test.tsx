// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

// Use the real RNW viewport and row layout.
vi.hoisted(() => vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)' || query === '(hover: none)',
    media: query, addEventListener: () => {}, removeEventListener: () => {},
})));
installSessionShellCommonModuleMocks({ reactNative: () => vi.importActual('react-native-web') });
vi.mock('react-native-reanimated', async () => {
    const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
// The gesture runtime is native; its detector draws no box of its own.
vi.mock('react-native-gesture-handler', async () => ({
    ...(await import('@/dev/testkit/mocks/gestureHandler')).createGestureHandlerMock(),
    GestureDetector: (props: { children?: React.ReactNode }) => props.children,
}));

const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
vi.doUnmock('@/agents/registry/registryUiBehavior');
vi.doUnmock('@/hooks/session/useDraft');

const { createSessionFixture } = await import('@/dev/testkit');
const { createModelBackedSessionItemTestComponent } = await import('./sessionItemRowViewModelTestFixture');
const { SessionItem } = await import('./SessionItem');
const { projectMyWorkSourceEntries } = await import('./myWorkSourceRows');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { Dimensions } = await import('react-native');
const Row = createModelBackedSessionItemTestComponent(SessionItem);

function setViewport(width: number, height: number) {
    Object.defineProperties(document.documentElement, {
        clientWidth: { configurable: true, value: width },
        clientHeight: { configurable: true, value: height },
    });
    window.dispatchEvent(new Event('resize'));
    expect(Dimensions.get('window').width).toBe(width);
    return { width, height };
}

it('aligns the Session, Review and Discussion marks and titles in the phone list', async () => {
    installWebLayoutBridge();
    const viewport = setViewport(390, 844);
    await home.reset();
    const accountId = 'mixed-rows-account';
    const serverId = await home.addHome({ name: 'Mixed Work', serverUrl: 'https://mixed-rows.test', accountId });
    const scope = { serverId, accountId };
    const sessionTitle = 'Release Session';
    const reviewTitle = 'Release Review';
    const discussionTitle = 'Release Discussion';
    const entries = projectMyWorkSourceEntries({
        showKindMarks: true,
        reviews: [{ run: null, review: { serverId, scope, workflowRunId: null, openedTitle: reviewTitle, item: {
            reviewId: 'mixed-review', projectSourceId: null, workflowId: null, subjectKind: 'repository',
            sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2,
            createdAt: 1, updatedAt: 2, counts: { total: 1, needsDecision: 0 },
            needsYou: { reviewId: 'mixed-review', roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
                requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false },
        } } }],
        discussions: [{ scope, items: [{
            id: 'mixed-discussion', ownerAccountId: accountId, encryptionMode: 'plain', anchor: null,
            access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: null, title: discussionTitle,
            latestMessage: { id: 'message', localId: null, seq: 1, authorAccountId: accountId,
                accountActor: { v: 1, accountId, profile: null }, producerV1: null, createdAt: 1 },
            messageSeq: 1, lastReadSeq: 0, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt: null,
            capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: false,
                sendToSession: false, manageAccess: true, leave: false },
        }] }],
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <InjectedAuthProvider credentials={{ token: 'mixed-rows' }}>
                <Row session={createSessionFixture({ id: 'mixed-session', metadata: { name: sessionTitle, host: 'dev', path: '/repo', flavor: 'claude' } })}
                    serverId={serverId} compact compactMinimal
                    rowViewModelOverrides={{ identityDisplay: 'agentLogo' }} />
                {entries.map(({ node }) => node.kind === 'my_work_source'
                    ? <React.Fragment key={node.id}>{node.sourceRow}</React.Fragment> : null)}
            </InjectedAuthProvider>,
        ));
        const titles = [sessionTitle, reviewTitle, discussionTitle];
        const layout = await measureWebLayout(host, { viewport, settle: act, texts: titles });
        const [session, ...sourceRows] = titles.map(title => layout.textRects(title)[0]!);
        for (const row of sourceRows) expect.soft(Math.abs(row.left - session!.left)).toBeLessThan(1);
        const marks = [...layout.rects].filter(([id]) => id.startsWith('session-list-agent-logo-')
            || id === 'my-work-review:mixed-review:kind-mark'
            || id === 'session-discussion-row-glyph-mixed-discussion').map(([, rects]) => rects[0]!);
        expect(marks).toHaveLength(3);
        const center = (rect: { left: number; right: number }) => (rect.left + rect.right) / 2;
        for (const mark of marks) expect.soft(Math.abs(center(mark) - center(marks[0]!))).toBeLessThan(1);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        await home.reset();
    }
});

it('gives a Session title the same space with or without a Home qualifier', async () => {
    installWebLayoutBridge();
    const viewport = setViewport(1440, 900);
    const title = 'QA first-page Session stays legible';
    const homeLabel = 'An unusually long Studio Home name';
    const serverId = await home.addHome({ name: homeLabel, serverUrl: 'https://studio-qualifier.test', accountId: 'mixed-rows-account' });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <InjectedAuthProvider credentials={{ token: 'mixed-rows' }}>
                <div style={{ width: 220 }}>
                    {[false, true].map(showServerBadge => <Row key={String(showServerBadge)}
                        session={createSessionFixture({ id: `mixed-qualifier-${showServerBadge}`, metadata: { name: title, host: 'dev', path: '/repo' } })}
                        serverId={serverId} serverName={homeLabel} showServerBadge={showServerBadge} compact compactMinimal />)}
                </div>
            </InjectedAuthProvider>,
        ));
        const layout = await measureWebLayout(host, { viewport, settle: act, texts: [title] });
        const [withoutBadge, withBadge] = layout.textRects(title);
        expect(withoutBadge?.width).toBeGreaterThan(0);
        expect(withBadge?.width).toBeCloseTo(withoutBadge!.width, 0);
        expect(host.querySelector('[aria-label*="An unusually long Studio Home name"]')).not.toBeNull();
    } finally {
        await act(async () => root.unmount());
        host.remove();
        await home.reset();
    }
});

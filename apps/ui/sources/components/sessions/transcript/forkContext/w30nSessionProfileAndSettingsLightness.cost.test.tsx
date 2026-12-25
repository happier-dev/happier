import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { Text } from '@/components/ui/text/Text';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal),
);
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { OS: 'web' },
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
        Dimensions: { get: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }) },
    }),
);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        pathname: () => '/session/s-child',
    }).module,
);
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key) => key }),
);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-image', () => ({ Image: 'Image' }));
vi.mock('react-native-gesture-handler', async () => (await import('@/dev/testkit/mocks/gestureHandler')).createGestureHandlerMock());
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItemLimit: 12 });
});

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

import { ForkDividerRow } from './ForkDividerRow';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { PhoneOpenTabsRail } from '@/components/appShell/workspace/PhoneOpenTabsRail';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { createWorkspaceState, reduceWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { ReviewCommentDraftFrame } from '@/components/ui/code/reviewComments/ReviewCommentDraftFrame';
import { CollectionColumnsMenuButton, collectionColumnsMenuColumns } from '@/components/ui/lists/collection/CollectionColumnsMenu';
import { formatExactCount } from '@/components/ui/navigation/tabBadge/tabBadgeModel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalStorageState = storage.getState();

afterEach(async () => {
    vi.restoreAllMocks();
    storage.setState(originalStorageState, true);
    await standardCleanup();
});

describe('W30-N session, profile, collection, and tab-badge lightness cost contracts', () => {
    it('ForkDividerRow does 0 renders across streaming parent & child session updates while reflecting parent rename', async () => {
        const serverId = 'srv-w30n';
        const parentId = 's-parent';
        const childId = 's-child';
        const parentSession = createSessionFixture({
            id: parentId,
            serverId,
            metadata: { path: '/repo', host: 'devbox', name: 'Original Parent' },
        });
        const childSession = createSessionFixture({
            id: childId,
            serverId,
            metadata: { path: '/repo', host: 'devbox', forkV1: { v: 1, parentSessionId: parentId, parentCutoffSeqInclusive: 5, createdAtMs: 1, strategy: 'provider_native' } },
        });
        storage.setState((state) => ({
            ...state,
            isDataReady: true,
            sessions: { ...state.sessions, [parentId]: parentSession, [childId]: childSession },
        }));

        const transcriptSource = {
            kind: 'session',
            sessionId: childId,
            serverId,
            navigate: () => {},
        } as unknown as React.ComponentProps<typeof SessionTranscriptSourceProvider>['source'];
        let commits = 0;

        const screen = await renderScreen(
            <SessionTranscriptSourceProvider source={transcriptSource}>
                <React.Profiler id="fork-divider" onRender={() => { commits += 1; }}>
                    <ForkDividerRow
                        parentSessionId={parentId}
                        childSessionId={childId}
                        parentCutoffSeqInclusive={5}
                        serverId={serverId}
                    />
                </React.Profiler>
            </SessionTranscriptSourceProvider>,
        );

        commits = 0;
        await act(async () => {
            for (let i = 1; i <= 6; i += 1) {
                storage.setState((state) => ({
                    ...state,
                    sessions: {
                        ...state.sessions,
                        [parentId]: {
                            ...state.sessions[parentId]!,
                            thinking: i % 2 === 1,
                            thinkingAt: 1_700_000_000_000 + i * 500,
                            activeAt: 1_700_000_000_000 + i * 500,
                            seq: (state.sessions[parentId]!.seq ?? 0) + 1,
                        },
                        [childId]: {
                            ...state.sessions[childId]!,
                            thinking: i % 2 === 0,
                            thinkingAt: 1_700_000_000_000 + i * 500,
                            activeAt: 1_700_000_000_000 + i * 500,
                            seq: (state.sessions[childId]!.seq ?? 0) + 1,
                        },
                    },
                }));
            }
        });

        expect(commits).toBe(0);

        // Real parent rename still updates the rendered title.
        await act(async () => {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    [parentId]: {
                        ...state.sessions[parentId]!,
                        metadata: { ...state.sessions[parentId]!.metadata!, name: 'Renamed Parent' },
                    },
                },
            }));
        });
        expect(commits).toBeGreaterThan(0);
        expect(screen.getTextContent()).toContain('session.forking.dividerTitleWithParent');
    });

    it('PhoneOpenTabsRail RailSessionMark does 0 renders across streaming session updates on open tabs', async () => {
        const serverId = 'srv-w30n';
        const s1 = createSessionFixture({
            id: 's-tab-1',
            serverId,
            metadata: { path: '/repo-1', host: 'devbox', machineId: 'm-1', flavor: 'claude' },
        });
        const s2 = createSessionFixture({
            id: 's-tab-2',
            serverId,
            metadata: { path: '/repo-2', host: 'devbox', machineId: 'm-1', flavor: 'codex' },
        });
        const scope = { serverId, accountId: 'acct-1' };
        storage.setState((state) => ({
            ...state,
            isDataReady: true,
            profileScope: scope,
            sessions: { ...state.sessions, 's-tab-1': s1, 's-tab-2': s2 },
        }));

        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: true, friends: false } });
        let state = createWorkspaceState({ id: 'tab-1', target: { kind: 'session', params: { id: 's-tab-1', ...scope } }, pinned: false, preview: false });
        state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: { id: 'tab-2', target: { kind: 'session', params: { id: 's-tab-2', ...scope } }, pinned: false, preview: false } });

        const workspaceNav: WorkspaceNavigationContextValue = {
            active: false,
            get state() { return state; },
            catalog,
            phone: { catalog, onTab: true, activateTab: () => {}, closeTab: () => {}, openHref: () => true },
            canGoBack: false,
            canGoForward: false,
            openHref: () => false,
            activateTab: () => {},
            closeTab: () => {},
            closeTabs: () => {},
            dispatch: (action) => { state = reduceWorkspaceState(state, action); },
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {},
            back: () => {},
            forward: () => {},
        };

        let railCommits = 0;
        await renderScreen(
            <WorkspaceNavigationProvider value={workspaceNav}>
                <React.Profiler id="phone-open-tabs-rail" onRender={() => { railCommits += 1; }}>
                    <PhoneOpenTabsRail />
                </React.Profiler>
            </WorkspaceNavigationProvider>,
        );

        railCommits = 0;
        await act(async () => {
            for (let i = 1; i <= 6; i += 1) {
                storage.setState((state) => ({
                    ...state,
                    sessions: {
                        ...state.sessions,
                        's-tab-1': {
                            ...state.sessions['s-tab-1']!,
                            thinking: i % 2 === 1,
                            thinkingAt: 1_700_000_000_000 + i * 500,
                            activeAt: 1_700_000_000_000 + i * 500,
                            seq: (state.sessions['s-tab-1']!.seq ?? 0) + 1,
                        },
                        's-tab-2': {
                            ...state.sessions['s-tab-2']!,
                            thinking: i % 2 === 0,
                            thinkingAt: 1_700_000_000_000 + i * 500,
                            activeAt: 1_700_000_000_000 + i * 500,
                            seq: (state.sessions['s-tab-2']!.seq ?? 0) + 1,
                        },
                    },
                }));
            }
        });

        expect(railCommits).toBe(0);
    });

    it('ReviewCommentDraftFrame holds 0 profile subscriptions for saved comments and ignores unrelated profile changes for drafts', async () => {
        let savedCommits = 0;
        let draftCommits = 0;
        const savedAuthor = { mark: <Text>A</Text>, name: 'Claude', meta: 'line 12' };

        await renderScreen(
            <>
                <React.Profiler id="saved-review-comment" onRender={() => { savedCommits += 1; }}>
                    <ReviewCommentDraftFrame author={savedAuthor}>
                        <Text>Saved body</Text>
                    </ReviewCommentDraftFrame>
                </React.Profiler>
                <React.Profiler id="draft-review-comment" onRender={() => { draftCommits += 1; }}>
                    <ReviewCommentDraftFrame>
                        <Text>Draft body</Text>
                    </ReviewCommentDraftFrame>
                </React.Profiler>
            </>,
        );

        savedCommits = 0;
        draftCommits = 0;

        await act(async () => {
            storage.setState((state) => ({
                ...state,
                profile: {
                    ...state.profile,
                    username: 'alice-updated-1',
                    firstName: 'Alice',
                },
            }));
            storage.setState((state) => ({
                ...state,
                profile: {
                    ...state.profile,
                    username: 'alice-updated-2',
                    lastName: 'Builder',
                },
            }));
        });

        expect(savedCommits).toBe(0);
        expect(draftCommits).toBe(0);

        // Even avatar/id change must never re-render a saved comment card with explicit author.
        await act(async () => {
            storage.setState((state) => ({
                ...state,
                profile: {
                    ...state.profile,
                    id: 'acct-new-id',
                    avatar: { path: 'avatars/new.png', url: 'https://example.test/new.png', width: 64, height: 64, updatedAt: 2 },
                },
            }));
        });
        expect(savedCommits).toBe(0);
    });

    it('CollectionColumnsMenuButton does 0 renders on unrelated profile mutations (username/avatar/firstName)', async () => {
        let menuCommits = 0;
        const columns = collectionColumnsMenuColumns(
            { id: 'name', title: 'Name' },
            [{ key: 'status', title: 'Status' }],
        );

        await renderScreen(
            <React.Profiler id="collection-columns-menu" onRender={() => { menuCommits += 1; }}>
                <CollectionColumnsMenuButton
                    collectionId="sessions.list"
                    columns={columns}
                    testID="w30n-columns"
                />
            </React.Profiler>,
        );

        menuCommits = 0;
        await act(async () => {
            storage.setState((state) => ({
                ...state,
                profile: {
                    ...state.profile,
                    username: 'bob-1',
                    firstName: 'Bob',
                    avatar: { path: 'avatars/bob.png', url: 'https://example.test/bob.png', width: 64, height: 64, updatedAt: 10 },
                },
            }));
            storage.setState((state) => ({
                ...state,
                profile: {
                    ...state.profile,
                    username: 'bob-2',
                    lastName: 'Changed',
                },
            }));
        });

        expect(menuCommits).toBe(0);
    });

    it('formatExactCount reuses cached Intl.NumberFormat instead of constructing one per call', () => {
        const OriginalNumberFormat = Intl.NumberFormat;
        let constructions = 0;
        const SpyNumberFormat = function (
            this: unknown,
            locales?: Intl.LocalesArgument,
            options?: Intl.NumberFormatOptions,
        ) {
            constructions += 1;
            return new OriginalNumberFormat(locales, options);
        } as unknown as typeof Intl.NumberFormat;
        SpyNumberFormat.supportedLocalesOf = OriginalNumberFormat.supportedLocalesOf.bind(OriginalNumberFormat);
        vi.spyOn(Intl, 'NumberFormat').mockImplementation(SpyNumberFormat);

        const outputs: string[] = [];
        for (let i = 0; i < 50; i += 1) {
            outputs.push(formatExactCount(7887 + i));
        }

        expect(outputs[0]).toBe(new OriginalNumberFormat().format(7887));
        expect(constructions).toBeLessThanOrEqual(2);
    });
});

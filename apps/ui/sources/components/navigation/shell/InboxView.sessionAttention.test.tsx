import React from 'react';
import renderer from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { storage } from '@/sync/domains/state/storageStore';
import { PermissionPromptCard } from '@/components/tools/shell/permissions/PermissionPromptCard';
import { UserActionPromptCard } from '@/components/tools/shell/userActions/UserActionPromptCard';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { createSessionFixture, createMachineFixture, createSessionMessagesFixture, createToolCallMessageFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import type { StorageState } from '@/sync/store/types';
import { createInboxItemRoute } from '@/components/inbox/inboxItemFocus';
import { markSessionAttentionSettled, markSessionPendingAnswer, registerPendingNavigationRuntime, type PendingNavigationInvocation } from '@/activity/source/pendingNavigationRuntime';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';



(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pushSpy = vi.hoisted(() => vi.fn());
const replaceSpy = vi.hoisted(() => vi.fn());
const windowState = vi.hoisted(() => ({ width: 390 }));
const pendingRequestObservedAt = Date.now();
const inboxFixtureState = vi.hoisted(() => ({
    includeHiddenVoiceTranscriptPermission: false,
    includeHiddenVoiceLateResult: false,
    contentReady: true,
}));
const primarySession = () => createSessionFixture({
    id: 'session-1',
    serverId: 'server-a',
    encryptionMode: inboxFixtureState.contentReady ? 'plain' : 'e2ee',
    encryptedContentAvailability: inboxFixtureState.contentReady ? 'ready' : undefined,
    active: true,
    presence: 'online',
    metadata: {
        name: 'Repo session',
        host: 'stale.local',
        path: '/Users/leeroy/repo',
        homeDir: '/Users/leeroy',
        machineId: 'machine-stale',
    },
    agentState: {
        controlledByUser: null,
        requests: {
            perm_1: {
                tool: 'Bash', kind: 'permission', arguments: { command: 'pwd' },
                createdAt: pendingRequestObservedAt - 1,
            },
            ask_1: {
                tool: 'AskUserQuestion', kind: 'user_action',
                arguments: { questions: [{ question: 'Continue?', header: 'Confirm', options: [{ label: 'Yes', description: 'Proceed' }] }] },
                createdAt: pendingRequestObservedAt,
            },
        },
        completedRequests: {},
    },
    viewer: {
        latestFailureSeq: null,
        readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
        relevance: { relevant: true, reasons: ['owned_by_me'] },
        follow: { follows: false, notificationLevel: null },
        notification: { level: 'important', source: 'owner' },
        attention: {
            needsAttention: true,
            reasons: ['permission_required', 'user_action_required'],
            primary: 'permission_required',
            presentation: inboxFixtureState.contentReady ? 'full' : 'status_only',
        },
    },
});
const storageState: Partial<StorageState> = {
    workflowRunsById: {},
    workflowRunListWindows: {},
    profile: { ...profileDefaults, id: 'me' },
    settings: { ...settingsDefaults },
    sessionMessages: {
        'session-1': createSessionMessagesFixture(),
        'hidden-voice': createSessionMessagesFixture({
            messageIdsOldestFirst: ['hidden-voice-tool-message'],
            messagesById: {
                'hidden-voice-tool-message': createToolCallMessageFixture({
                    id: 'hidden-voice-tool-message',
                    localId: null,
                    createdAt: pendingRequestObservedAt,
                    children: [],
                    tool: {
                        id: 'hidden-voice-permission',
                        name: 'Bash',
                        state: 'running',
                        input: { command: 'git status' },
                        createdAt: pendingRequestObservedAt,
                        startedAt: pendingRequestObservedAt,
                        completedAt: null,
                        description: 'Inspect repository status',
                        permission: {
                            id: 'hidden-voice-permission',
                            status: 'pending',
                            kind: 'permission',
                        },
                    },
                }),
            },
        }),
        'hidden-voice-late-result': createSessionMessagesFixture(),
    },
    get sessions() {
        return {
            'session-1': primarySession(),
            ...(inboxFixtureState.includeHiddenVoiceTranscriptPermission ? {
                'hidden-voice': createSessionFixture({
                    id: 'hidden-voice', serverId: 'server-a', encryptionMode: 'plain', active: true,
                    presence: 'online', pendingPermissionRequestCount: 1,
                    metadata: {
                        name: 'Hidden Voice session', host: 'stale.local', path: '/Users/leeroy/repo', homeDir: '/Users/leeroy', machineId: 'machine-stale',
                        systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true },
                    },
                    viewer: {
                        latestFailureSeq: null,
                        readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
                        relevance: { relevant: true, reasons: ['owned_by_me'] },
                        follow: { follows: false, notificationLevel: null },
                        notification: { level: 'important', source: 'owner' },
                        attention: { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' },
                    },
                }),
            } : {}),
            ...(inboxFixtureState.includeHiddenVoiceLateResult ? {
                'hidden-voice-late-result': createSessionFixture({
                    id: 'hidden-voice-late-result', serverId: 'server-a', encryptionMode: 'plain', active: false,
                    presence: 1, seq: 2, latestReadyEventSeq: 2,
                    metadata: {
                        name: 'Global Voice late result', host: 'stale.local', path: '/Users/leeroy/repo', homeDir: '/Users/leeroy', machineId: 'machine-stale',
                        systemSessionV1: { v: 1, key: 'voice_conversation_retired', hidden: true },
                    },
                    viewer: {
                        latestFailureSeq: null,
                        readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: 2 },
                        relevance: { relevant: true, reasons: ['owned_by_me'] },
                        follow: { follows: false, notificationLevel: null },
                        notification: { level: 'important', source: 'owner' },
                        attention: { needsAttention: true, reasons: ['ready_after_read'], primary: 'ready_after_read', presentation: 'full' },
                    },
                }),
            } : {}),
        };
    },
    get sessionListRowsByServerId() {
        const current = primarySession();
        // The latest server row carries the rebound target while the hydrated snapshot is older.
        const newer = createSessionFixture({ ...current, seq: current.seq + 1, metadataVersion: current.metadataVersion + 1,
            metadata: { ...current.metadata!, machineId: 'machine-target' } });
        return { 'server-a': { 'session-1': buildSessionListRenderableFromSession(newer) } };
    },
    ordinarySessionListMembershipByServerId: { 'server-a': ['session-1'] },
    sessionListIndexByServerId: {
        'server-a': [{ type: 'session', serverId: 'server-a', sessionId: 'session-1', groupKey: 'active', groupKind: 'active' }],
    },
    concurrentSessionListCacheByServerId: {},
    isDataReady: true,
    machines: {
        'machine-stale': createMachineFixture({
            id: 'machine-stale',
            active: false,
            activeAt: 1,
            replacedByMachineId: 'machine-target',
            replacedAt: 2,
            replacementReason: 'manual_repair',
            replacementSource: 'manual',
            metadata: { ...createMachineFixture().metadata!, host: 'stale.local' },
        }),
        'machine-target': createMachineFixture({
            id: 'machine-target',
            active: true,
            activeAt: 10,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Rebound workstation', host: 'workstation.local' },
        }),
    },
    get machineListByServerId() {
        return { 'server-a': Object.values(this.machines ?? {}) };
    },
    machineListStatusByServerId: { 'server-a': 'idle' },

};

const initialStorageState = storage.getState();
async function renderAttentionScreen(element: React.ReactElement) {
    // Use the production store and selectors over the case's canonical Session/message fixtures.
    storage.setState({ ...initialStorageState, ...storageState }, true);
    return renderScreen(<AppPaneProvider>{element}</AppPaneProvider>);
}

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// The recycler is a renderer/platform boundary: this substitute draws every row it is given.
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: windowState.width, height: 844, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: { push: pushSpy, replace: replaceSpy },
}).module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('@/components/ui/popover/Popover', async original =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(original));
vi.mock('expo-image', () => ({ Image: 'Image' }));
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/track/tracking', () => ({ tracking: null }));
// The sync runtime is the network boundary: a visible Session row demands its content through it, and the
// Session open beside the list hydrates through it (left pending here).
vi.mock('@/sync/sync', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/sync')>(),
    sync: { hydrateSessionListRows: vi.fn(async () => undefined), ensureSessionVisibleForMessageRoute: vi.fn(() => new Promise(() => {})) },
}));
// `SessionView` is the one Session renderer, with its own tests; the detail beside the list only has to hold it.
vi.mock('@/components/sessions/shell/SessionView', () => ({ SessionView: () => React.createElement('SessionView') }));

// Load the source dependency closure outside the interaction tests' timeout budget. The list body is a
// lazy chunk of the view, so its closure loads here too instead of inside the first rendered case.
await import('./InboxView');
await import('@/components/inbox/InboxContent');
await import('@/components/inbox/detail/InboxItemDetail');

describe('InboxView session attention', () => {
    beforeEach(() => {
        pushSpy.mockReset();
        replaceSpy.mockReset();
        windowState.width = 390;
        inboxFixtureState.includeHiddenVoiceTranscriptPermission = false;
        inboxFixtureState.includeHiddenVoiceLateResult = false;
        inboxFixtureState.contentReady = true;
    });

    afterEach(() => {
        standardCleanup();
        storage.setState(initialStorageState, true);
    });

    it('renders actionable grouped session attention with machine and path context', async () => {
        const { InboxView } = await import('./InboxView');

        const screen = await renderAttentionScreen(<InboxView />);
        const tree = screen.tree;

        expect(tree!.findAllByTestId('inbox.session_attention.session-1')).toHaveLength(1);
        expect(tree!.findAllByType(PermissionPromptCard)).toHaveLength(1);
        expect(screen.findByTestId('inbox.question.ask_1.choice:0')).not.toBeNull();

        const text = screen.getTextContent();
        expect(text).toContain('Repo session');
        expect(text).toContain('Rebound workstation');
        expect(text).toContain('repo');
        expect(text).not.toContain('status.permissionRequired');
    });

    it('groups approvals before one Oldest section through the Inbox content', async () => {
        const { InboxStatesSpecimen } = await import('@/components/dev/inbox/InboxStatesSpecimen');
        const specimen = await renderAttentionScreen(<InboxStatesSpecimen scene="questionsOldest" />);
        const sections = specimen.tree.root.findAll(node => typeof node.type === 'string'
            && ['inbox.type.approval', 'inbox.type.oldest'].includes(node.props.testID));
        expect(sections.map(section => section.props.testID)).toEqual(['inbox.type.approval', 'inbox.type.oldest']);
        expect(specimen.getTextContent()).toContain('inbox.work.showFirst.oldestSection');
    });

    it('hides retained attention titles, paths and requests when content readiness is unknown', async () => {
        inboxFixtureState.contentReady = false;
        const { InboxView } = await import('./InboxView');
        const screen = await renderAttentionScreen(<InboxView />);
        const tree = screen.tree;
        expect(tree.findAllByTestId('inbox.session_attention.session-1')).toHaveLength(1);
        expect(tree.findAllByType(ItemGroup).some((group) => group.props.title === 'Repo session')).toBe(false);
        expect(screen.getTextContent()).not.toContain('Repo session');
        expect(screen.getTextContent()).not.toContain('~/repo');
        expect(tree.findAllByType(PermissionPromptCard)).toHaveLength(0);
        expect(tree.findAllByType(UserActionPromptCard)).toHaveLength(0);
    });

    it('keeps a qualified card out of a same-id session on another Home', async () => {
        const { InboxSessionAttentionGroupCard } = await import('@/components/inbox/sessionAttention/InboxSessionAttentionGroupCard');
        const session = createSessionFixture({
            id: 'session-1',
            serverId: 'home-b',
            encryptionMode: 'plain',
            active: true,
            presence: 'online',
            metadata: { name: 'Home B session', host: 'home-b-host', path: '/home/b/project', homeDir: '/home/b', machineId: 'machine-b' },
        });
        const screen = await renderAttentionScreen(<InboxSessionAttentionGroupCard
            identityDisplay="none"
            connected={false}
            session={session}
            serverId="home-b"
            contextLine={null}
            permissionRequests={[]}
            userActionRequests={[]}
        />);
        const text = screen.getTextContent();
        expect(text).toContain('Home B session');
        expect(text).not.toContain('~/project');
        expect(text).not.toContain('/Users/leeroy/repo');
    });

    it('renders a transcript-only hidden Voice permission as an actionable Inbox card', async () => {
        inboxFixtureState.includeHiddenVoiceTranscriptPermission = true;
        const { InboxView } = await import('./InboxView');

        const screen = await renderAttentionScreen(<InboxView />);
        const tree = screen.tree;

        const hiddenVoiceCard = tree.findByTestId('inbox.session_attention.hidden-voice');
        expect(hiddenVoiceCard).not.toBeNull();
        if (!hiddenVoiceCard) {
            throw new Error('Expected hidden Voice permission card.');
        }
        expect(
            tree.findAllByType(PermissionPromptCard)
                .some((card) => card.props.request.id === 'hidden-voice-permission'),
        ).toBe(true);

        await tree.pressByTestIdAsync('inbox.session_attention.server-a.hidden-voice');
        expect(pushSpy).toHaveBeenCalledWith('/session/hidden-voice?serverId=server-a');
    });

    it('selects a request card beside the list and draws it open, instead of leaving the Inbox', async () => {
        windowState.width = 1440;
        const { InboxView } = await import('./InboxView');
        const focusedItem = { kind: 'session', serverId: 'server-a', id: 'session-1' } as const;
        const screen = await renderAttentionScreen(<InboxView />);
        await renderer.act(async () => screen.findHostByTestId('inbox.layout')!.props.onLayout({ nativeEvent: { layout: { width: 1384, height: 800 } } }));
        const header = 'inbox.session_attention.server-a.session-1';
        expect(screen.findHostByTestId(header)?.props['aria-current']).toBeUndefined();
        await screen.tree.pressByTestIdAsync(header);
        // One step after the list, so Back returns to it.
        expect(pushSpy.mock.calls).toEqual([[createInboxItemRoute(focusedItem, 'needs_you')]]);
        await screen.update(<AppPaneProvider><InboxView focusedItem={focusedItem} /></AppPaneProvider>);
        await renderer.act(async () => screen.findHostByTestId('inbox.layout')!.props.onLayout({ nativeEvent: { layout: { width: 1384, height: 800 } } }));
        expect(screen.findHostByTestId(header)?.props['aria-current']).toBe('page');
        // Needs you moves on after an answer in the item open beside its list (whose transcript names no
        // surface: the marker every answer calls) and after its Settle.
        await renderer.act(async () => { await vi.dynamicImportSettled(); });
        await vi.waitFor(() => expect(screen.findHostByTestId('inbox.detail')).not.toBeNull());
        const next = vi.fn(async (_invocation: PendingNavigationInvocation) => ({ status: 'opened' as const }));
        const unregister = registerPendingNavigationRuntime(next);
        try {
            const paneSession = { serverId: 'server-a', sessionId: 'session-1' };
            await renderer.act(async () => { markSessionPendingAnswer(paneSession, 'pane-request'); });
            expect(next).toHaveBeenCalledTimes(1);
            expect(next).toHaveBeenLastCalledWith({
                excluding: null,
                excludingAnsweredRequests: { address: paneSession, occurrences: [{ ...paneSession, requestId: 'pane-request' }] },
                afterAnswer: true,
                openItem: expect.any(Function),
            });
            await renderer.act(async () => { markSessionAttentionSettled(paneSession); });
            expect(next).toHaveBeenCalledTimes(2);
            expect(next).toHaveBeenLastCalledWith({ excluding: paneSession, afterAnswer: true, openItem: expect.any(Function) });
            // The next row opens in this pane, beside the list, rather than on its own page.
            const nextItem = { kind: 'session', serverId: 'server-a', id: 'session-2' } as const;
            await renderer.act(async () => { next.mock.lastCall![0].openItem!(nextItem); });
            expect(replaceSpy).toHaveBeenLastCalledWith(createInboxItemRoute(nextItem, 'needs_you'));
            expect(pushSpy).toHaveBeenCalledTimes(1);
        } finally { unregister(); }
    });

    describe('moving through the list with the arrow keys', () => {
        const arrowDown = () => {
            const event = new Event('keydown', { cancelable: true });
            for (const [name, value] of Object.entries({ key: 'ArrowDown', code: 'ArrowDown', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false })) {
                Object.defineProperty(event, name, { value });
            }
            window.dispatchEvent(event);
        };
        beforeEach(() => {
            vi.stubGlobal('window', new EventTarget());
            vi.stubGlobal('navigator', { platform: 'Linux' });
        });
        afterEach(() => { vi.unstubAllGlobals(); });
        const renderWithKeys = async (listWidth: number) => {
            windowState.width = listWidth + 56;
            const { InboxView } = await import('./InboxView');
            const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
            const screen = await renderAttentionScreen(<KeyboardShortcutProvider handlers={{}}><InboxView /></KeyboardShortcutProvider>);
            await renderer.act(async () => screen.findHostByTestId('inbox.layout')!.props.onLayout({ nativeEvent: { layout: { width: listWidth, height: 800 } } }));
            return screen;
        };

        it('selects the first item where it opens beside the list', async () => {
            await renderWithKeys(1384);
            await renderer.act(async () => arrowDown());
            expect(pushSpy).toHaveBeenCalledTimes(1);
        });

        it('offers the key hints only beside the detail pane and only over rows to move through', async () => {
            vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => ({ matches: true }) }));
            vi.stubGlobal('navigator', { platform: 'Linux', maxTouchPoints: 0 });
            const withKeys = await renderWithKeys(1384);
            expect(withKeys.findByTestId('inbox.key_hints')).not.toBeNull();
            // Mentions holds nothing here: no keys to teach over an empty page.
            await renderer.act(async () => { withKeys.findByTestId('inbox.view:mentions')!.props.onPress?.(); });
            expect(withKeys.findByTestId('inbox.key_hints')).toBeNull();
            await withKeys.unmount();
            const whole = await renderWithKeys(700);
            expect(whole.findByTestId('inbox.key_hints')).toBeNull();
        });

        it('does not walk away to the item\'s own page where the list is the whole page', async () => {
            await renderWithKeys(700);
            await renderer.act(async () => arrowDown());
            expect(replaceSpy).not.toHaveBeenCalled();
            expect(pushSpy).not.toHaveBeenCalled();
        });
    });

    it('navigates an unread hidden post-Voice result to its exact scoped session', async () => {
        inboxFixtureState.includeHiddenVoiceLateResult = true;
        const { InboxView } = await import('./InboxView');

        const screen = await renderAttentionScreen(<InboxView />);
        const tree = screen.tree;
        // A finished result to read lives in the Inbox's Updates view (ORC R-10, lab `inbox-I1`).
        const updatesTab = tree.findByTestId('inbox.view:updates');
        if (!updatesTab) throw new Error('Expected the Inbox Updates view tab.');
        await renderer.act(async () => {
            updatesTab.props.onPress?.();
        });
        const lateResultItem = tree.findByTestId('inbox.ready_session.server-a.hidden-voice-late-result');
        expect(screen.getTextContent()).toContain('Global Voice late result');
        expect(lateResultItem).not.toBeNull();
        if (!lateResultItem) {
            throw new Error('Expected hidden Voice late-result Inbox item.');
        }

        await renderer.act(async () => {
            lateResultItem.props.onPress();
        });

        expect(pushSpy).toHaveBeenCalledTimes(1);
        expect(pushSpy).toHaveBeenCalledWith(
            '/session/hidden-voice-late-result?serverId=server-a',
        );
    });

});

import { replacePersistentUiStateForTest, PersistedPaneScopesSchema } from '@/dev/testkit/harness/persistentUiState';
import { paneUiState } from '@/sync/domains/state/filePaneUiState';
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPendingMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

installDisconnectedServerSocketBoundary();
let pathname = '/session/s1';
let urlParams: Record<string, string> = {};
let resetRouterParams = () => {};
let showComposerInstruments = false;
const setParams = vi.fn();
const pendingRequests: string[] = [];
let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let previousStorage: ReturnType<typeof storage.getState>;

installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({ useWindowDimensions: () => ({ width: 1200, height: 800 }) });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const router = createExpoRouterMock({ pathname: () => pathname, params: () => urlParams, router: { push: vi.fn(), back: vi.fn(), replace: vi.fn(), setParams } });
        resetRouterParams = router.resetParams;
        return router.module;
    },
    storage: async importOriginal => importOriginal(),
});

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return { ...createReactNavigationNativeMock(), useFocusEffect: () => {}, useIsFocused: () => true };
});
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons', Octicons: 'Octicons' }));
vi.mock('react-native-safe-area-context', async () => {
    const { createSafeAreaContextMock } = await import('@/dev/testkit/mocks/safeAreaContext');
    return createSafeAreaContextMock();
});
vi.mock('@/components/sessions/transcript/AgentContentView', () => ({
    AgentContentView: (props: React.PropsWithChildren<{ input?: React.ReactNode }>) => React.createElement('AgentContentView', props, props.input),
}));
vi.mock('@/components/appShell/panes/AppPaneScopeHost', () => ({
    AppPaneScopeHost: (props: { main?: React.ReactNode }) => React.createElement('AppPaneScopeHost', props, props.main),
}));
vi.mock('@/components/sessions/shell/view/SessionPaneHeader', () => ({ SessionPaneHeader: () => null }));
vi.mock('@/components/sessions/transcript/ChatList', () => ({ ChatList: () => React.createElement('ChatList') }));
vi.mock('@/components/sessions/agentInput', async () => {
    const { SessionInstrumentStrip } = await import('@/components/sessions/agentInput/instrumentStrip/SessionInstrumentStrip');
    type StatusProps = Pick<React.ComponentProps<typeof SessionInstrumentStrip>, 'statusBadges' | 'activeStatusBadgeKey' | 'onActiveStatusBadgeKeyChange'>;
    return { AgentInput: ({ statusBadges, activeStatusBadgeKey, onActiveStatusBadgeKeyChange }: StatusProps) => showComposerInstruments
        ? <SessionInstrumentStrip statusBadges={statusBadges} activeStatusBadgeKey={activeStatusBadgeKey} onActiveStatusBadgeKeyChange={onActiveStatusBadgeKeyChange} />
        : null };
});
vi.mock('@/components/sessions/actions/SessionHeaderActionMenu', () => ({ SessionHeaderActionMenu: () => null }));
vi.mock('@/components/sessions/attachments/AttachmentFilePicker', () => ({ AttachmentFilePicker: () => null }));

vi.mock('@/components/ui/forms/Deferred', () => ({ Deferred: (props: React.PropsWithChildren) => props.children }));
vi.mock('@/components/ui/empty/EmptyMessages', () => ({ EmptyMessages: () => React.createElement('EmptyMessages') }));
vi.mock('@/components/sessions/pending/PendingMessagesDragReorderList', () => ({ PendingMessagesDragReorderList: () => React.createElement('PendingMessagesDragReorderList') }));

vi.doUnmock('@/sync/domains/state/storage');
vi.doUnmock('@/hooks/session/useDraft');
vi.doUnmock('@/agents/registry/registryUiBehavior');
const { storage } = await import('@/sync/domains/state/storage');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { SessionView } = await import('./SessionView');
let pane: ReturnType<typeof useAppPaneScope>;

function PaneProbe() {
    pane = useAppPaneScope(createSessionPaneScopeId('s1', account.home.id));
    return null;
}

function Wrapper({ children }: React.PropsWithChildren) {
    return <InjectedAuthProvider credentials={account.credentials}><AppPaneProvider><PaneProbe />{children}</AppPaneProvider></InjectedAuthProvider>;
}

async function renderSessionView() {
    return renderScreen(<SessionView id="s1" routeServerId={account.home.id} />, { wrapper: Wrapper });
}

describe('SessionView (right pane auto-open)', () => {
    beforeEach(async () => {
        pathname = '/session/s1';
        showComposerInstruments = false;
        urlParams = {};
        // The router keeps the params a Session wrote to its address.
        resetRouterParams();
        setParams.mockClear();
        pendingRequests.length = 0;
        previousStorage = storage.getState();
        // The web App loads its saved drafts before it restores the Account.
        await prepareSessionDraftPersistenceStorage();
        await loadSyncSingletonForTests();
        account = await restoreServerAccountForTest({ serverUrl: 'https://session-right-pane.test', accountId: 'pane-account', request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: 'pane-account' }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v2/sessions/s1/pending' && (!init?.method || init.method === 'GET')) {
                pendingRequests.push(path);
                return Response.json({ pending: [] });
            }
            if (path === '/v1/sessions/s1/messages') return Response.json({ messages: [], hasMore: false, nextBeforeSeq: null });
            const bootstrapResponse = createEmptyAccountBootstrapHttpResponse(path, init);
            if (bootstrapResponse) return bootstrapResponse;
            return new Response('{}', { status: 404 });
        } });
        await waitForHomeGovernance(() => {
            expect(storage.getState().profileScope?.accountId).toBe('pane-account');
            expect(storage.getState().isDataReady).toBe(true);
        });
        storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: account.home.id, active: true })]);
        (replacePersistentUiStateForTest(paneUiState, PersistedPaneScopesSchema.parse({})), storage.getState().applyLocalSettings({ sessionsRightPaneDefaultOpen: false, uiMultiPanePanelsEnabled: true }, { persist: false }));
        pendingRequests.length = 0;
    });

    afterEach(async () => {
        await standardCleanup();
        const { scmStatusSync } = await import('@/scm/scmStatusSync');
        scmStatusSync.stop('s1', account.home.id);
        await account.dispose();
        storage.setState(previousStorage, true);
    });

    it('opens right pane on first visit when sessionsRightPaneDefaultOpen is enabled and no prior tab state exists', async () => {
        storage.getState().applyLocalSettings({ sessionsRightPaneDefaultOpen: true }, { persist: false });
        await renderSessionView();
        expect(pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'files' });
    });

    it('does not force open right pane when the user previously interacted (activeTabId set)', async () => {
        storage.getState().applyLocalSettings({ sessionsRightPaneDefaultOpen: true }, { persist: false });
        const screen = await renderScreen(<React.Fragment />, { wrapper: Wrapper });
        await act(async () => { pane.setRightTab('git'); pane.closeRight(); });
        await screen.update(<SessionView id="s1" routeServerId={account.home.id} />);
        expect(pane.scopeState?.right).toMatchObject({ isOpen: false, activeTabId: 'git' });
    });

    it('does not open right pane when the setting is disabled', async () => {
        await renderSessionView();
        expect(pane.scopeState?.right?.isOpen ?? false).toBe(false);
    });

    it('opens Work from the line above the message field, and a badge as a popover when the Session has a goal', async () => {
        const { SessionWorkStatePopover } = await import('@/components/sessions/workState/SessionWorkStatePopover');
        const { SessionWorkerQuestion } = await import('@/components/sessions/work/SessionWorkerQuestion');
        showComposerInstruments = true;
        const lead = storage.getState().sessions.s1!;
        const badgeId = 'session-work-state-status-badge';
        const now = Date.now();
        const worker = createSessionFixture({ id: 'worker', serverId: account.home.id,
            manager: { sessionId: lead.id }, active: true, activeAt: now, presence: 'online', latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: now,
        });
        storage.getState().applySessions([worker]);
        const screen = await renderSessionView();
        // A working helper needs no question surface or Work-source subscription in the composer.
        expect(screen.findAllByType(SessionWorkerQuestion.type)).toHaveLength(0);
        expect(screen.findHostByTestId(badgeId)).toBeNull();
        await screen.pressByTestIdAsync('session-work-line');
        expect(pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'agents' });
        await act(async () => {
            pane.closeRight();
            storage.getState().applySessions([{ ...lead, metadata: { ...lead.metadata!, sessionWorkStateV1: {
                v: 1, backendId: 'codex', updatedAt: now, items: [
                    { id: 'goal:review', kind: 'goal', origin: 'vendor', status: 'active', title: 'Review the work', updatedAt: now },
                    { id: 'todo:review', kind: 'todo', origin: 'vendor', status: 'pending', title: 'Read the diff', updatedAt: now },
                ],
            } } }]);
        });
        expect(screen.findHostByTestId(badgeId)?.props.accessibilityState?.expanded).toBe(false);
        await screen.pressByTestIdAsync(badgeId);
        expect(screen.findHostByTestId(badgeId)?.props.accessibilityState?.expanded).toBe(true);
        const popover = screen.findByType(SessionWorkStatePopover);
        expect(popover.props.session).toEqual({ sessionId: lead.id, serverId: account.home.id });
        expect(popover.props.open).toBe(true);
        expect(screen.findHostByTestId('session-work-state-item-todo-review-make-task')).not.toBeNull();
        expect(pane.scopeState?.right?.isOpen).toBe(false);

        await act(async () => storage.getState().applySessions([{ ...worker, agentState: { requests: {
            'review-question': {
                tool: 'AskUserQuestion', kind: 'user_action', source: 'session.needs_you.raise', turnId: 'review', createdAt: now,
                questionV1: { mode: 'wait', type: 'decision', lasting: false }, currentHandler: { kind: 'person' },
                arguments: { questions: [{ id: 'review', question: 'Review the work?', selection: 'single',
                    options: [{ id: 'yes', label: 'Yes' }, { id: 'later', label: 'Later' }] }] },
            },
        } } }]));
        expect(screen.findHostByTestId('session-work-needs-you-prompts:session:worker')).not.toBeNull();
    });

    it.each([true, false])('asks before the Bot in the message field pauses, and writes only when the person agrees (%s)', async agrees => {
        const { Modal } = await import('@/modal');
        const { sessionDisplayActions } = await import('@/sync/ops/sessions/sessionDisplayActions');
        const { t } = await import('@/text');
        const confirm = vi.spyOn(Modal, 'confirm').mockImplementation(async () => agrees as never);
        const write = vi.spyOn(sessionDisplayActions, 'setBotPausedAt').mockResolvedValue({ ok: true, result: null } as never);
        try {
            showComposerInstruments = true;
            const session = storage.getState().sessions.s1!;
            storage.getState().applySessions([{ ...session, metadata: { ...session.metadata!, bot: { kind: 'bot' as const } } }]);
            const screen = await renderSessionView();
            await screen.pressByTestIdAsync('session-work-state-status-badge');
            await screen.pressByTestIdAsync('session-work-state-bot-toggle-pause');
            await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
            // This Home doesn't answer for the Bot's automations: the dialog says so, and Pause stays possible.
            expect(confirm.mock.lastCall?.[2]?.facts).toContainEqual({ label: t('sessionWork.automationsPane.pausePreview.stops'),
                value: t('sessionWork.automationsPane.pausePreview.unread') });
            await act(async () => {});
            expect(write.mock.calls).toEqual(agrees ? [['s1', expect.any(Number), { serverId: account.home.id }]] : []);
        } finally {
            confirm.mockRestore();
            write.mockRestore();
        }
    });

    it('opens a helper beside the chat from its name in the line above the message field', async () => {
        const now = Date.now();
        storage.getState().applySessions([createSessionFixture({ id: 'worker', serverId: account.home.id, manager: { sessionId: 's1' }, active: true, activeAt: now,
            presence: 'online', latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now, metadata: { path: '/work', host: 'laptop', name: 'Sale page' } })]);
        const screen = await renderSessionView();
        await screen.pressByTestIdAsync('session-work-line-name:session:worker');
        expect(pane.scopeState?.details.isOpen).toBe(true);
        expect(pane.scopeState?.details.tabs).toMatchObject([{ title: 'Sale page' }]);
        expect(pane.scopeState?.right?.isOpen ?? false).toBe(false);
    });

    it('says after a Stop of the lead that a helper goes on, how many results wait, and offers to stop both', async () => {
        const { t } = await import('@/text');
        const now = Date.now();
        const lead = { ...storage.getState().sessions.s1!, activeAt: now, presence: 'online' as const,
            latestTurnStatus: 'cancelled' as const, latestTurnStatusObservedAt: now };
        const worker = createSessionFixture({ id: 'worker', serverId: account.home.id, manager: { sessionId: 's1' }, active: true, activeAt: now,
            presence: 'online', latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now });
        storage.getState().applySessions([lead, worker]);
        const screen = await renderSessionView();
        const line = () => screen.findHostByTestId('session-work-line')?.props.accessibilityLabel as string | undefined;
        const results = (count: number) => t('stepIn.line.results', { count });
        expect(line()).toContain(t('sessionWork.strip.stillWorking', { count: 1 }));
        expect(line()).not.toContain(results(1));
        expect(screen.findHostByTestId('session-crew-stop-all')).not.toBeNull();

        await act(async () => storage.getState().applySessions([{ ...lead, agentState: { heldContextCount: 2 }, agentStateVersion: lead.agentStateVersion + 1 }]));
        expect(line()).toContain(t('sessionWork.strip.stillWorking', { count: 1 }));
        expect(line()).toContain(results(2));
        expect(screen.findAllHostsByTestId('session-work-line')).toHaveLength(1);

        await act(async () => storage.getState().applySessions([{ ...worker, latestTurnStatus: 'completed', latestTurnStatusObservedAt: now + 1 }]));
        expect(line()).toContain(results(2));
        expect(screen.findHostByTestId('session-crew-stop-all')).toBeNull();
    });

    it('says nothing about waiting results where the Session carries no agent state', async () => {
        storage.getState().applySessions([{ ...storage.getState().sessions.s1!, latestTurnStatus: 'cancelled', agentState: null }]);
        const screen = await renderSessionView();
        expect(screen.findHostByTestId('session-work-line')).toBeNull();
        expect(screen.findHostByTestId('session-crew-stop-all')).toBeNull();
    });

    it('keeps URL pane sync enabled when multi-pane setting is unset', async () => {
        // A missing persisted preference is normalized by the real LocalSettings owner.
        const { uiMultiPanePanelsEnabled: _removed, ...saved } = storage.getState().localSettings;
        const { localSettingsParse } = await import('@/sync/domains/settings/localSettings');
        storage.setState({ localSettings: localSettingsParse(saved) });
        urlParams = { right: 'git' };
        await renderSessionView();
        expect(pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'git' });
    });

    it('disables URL pane sync while the browser is on the details route', async () => {
        pathname = '/session/s1/details';
        urlParams = { right: 'git' };
        await renderSessionView();
        expect(pane.scopeState?.right?.isOpen ?? false).toBe(false);
        expect(setParams).not.toHaveBeenCalled();
    });

    it('re-fetches pending messages when the session view remounts with a pending queue rendered', async () => {
        const { PendingMessagesTranscriptBlock } = await import('@/components/sessions/pending/PendingMessagesTranscriptBlock');
        const content = <>
            <PendingMessagesTranscriptBlock sessionId="s1" pendingMessages={[createPendingMessageFixture({ id: 'p1', localId: 'p1', text: 'pending' })]} discardedMessages={[]} />
            <SessionView id="s1" routeServerId={account.home.id} />
        </>;
        const screen = await renderScreen(content, { wrapper: Wrapper });
        await waitForHomeGovernance(() => {
            expect(pendingRequests).toHaveLength(1);
            expect(storage.getState().sessionPending.s1?.isLoaded).toBe(true);
        });
        await screen.unmount();
        storage.setState({ sessionPending: {} });
        await renderScreen(content, { wrapper: Wrapper });
        await waitForHomeGovernance(() => {
            expect(pendingRequests).toHaveLength(2);
            expect(storage.getState().sessionPending.s1?.isLoaded).toBe(true);
        });
    });
});

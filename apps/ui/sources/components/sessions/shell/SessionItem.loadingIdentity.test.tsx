import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, createSessionListRenderableSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { createSessionItemRowViewModel } from './sessionItemRowViewModelTestFixture';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native-gesture-handler', () => ({
    Swipeable: 'Swipeable',
    GestureDetector: (props: any) => React.createElement('GestureDetector', props, props.children),
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
    Octicons: 'Octicons',
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
    TextInput: 'TextInput',
}));

installSessionShellCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
    storage: async (importOriginal) => importOriginal(),
});

vi.doUnmock('@/sync/domains/state/storage');
vi.doUnmock('@/hooks/session/useDraft');
vi.doUnmock('@/agents/registry/registryUiBehavior');

const storageModule = await import('@/sync/domains/state/storage');
const useSessionListRenderableWithServerScopeSpy = vi.spyOn(storageModule, 'useSessionListRenderableWithServerScope');
const useHasUnreadMessagesSpy = vi.spyOn(storageModule, 'useHasUnreadMessages');

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => React.createElement('DropdownMenu', props),
}));

vi.mock('@/components/ui/avatar/Avatar', () => ({
    Avatar: 'Avatar',
}));

vi.mock('@/components/ui/status/StatusDot', () => ({
    StatusDot: 'StatusDot',
}));

vi.mock('@/hooks/session/useNavigateToSession', () => ({
    useNavigateToSession: () => vi.fn(),
}));

vi.mock('@/hooks/ui/useHappyAction', () => ({
    useHappyAction: (_fn: unknown) => [false, vi.fn()],
}));

vi.mock('./sessionPinIcons', () => ({
    PinIcon: (props: Record<string, unknown>) => React.createElement('PinIcon', props),
    PinSlashIcon: (props: Record<string, unknown>) => React.createElement('PinSlashIcon', props),
}));

vi.mock('./sessionTagIcons', () => ({
    TagIcon: (props: Record<string, unknown>) => React.createElement('TagIcon', props),
}));

function createMetadataPendingSession(id: string) {
    return createSessionFixture({
        id,
        active: false,
        activeAt: 1,
        createdAt: 1,
        updatedAt: 1,
        metadata: null,
        presence: 1,
    });
}

function createMetadataUnavailableSession(id: string): SessionListRenderableSession & { metadataUnavailable?: boolean } {
    return createSessionListRenderableSessionFixture({
        id,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: false,
        activeAt: 1,
        archivedAt: null,
        metadata: null,
        metadataVersion: 1,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 1,
        metadataUnavailable: true,
        encryptionMode: 'plain',
        encryptedContentAvailability: 'ready',
    });
}

describe('SessionItem loading identity', () => {
    beforeEach(() => {
        useSessionListRenderableWithServerScopeSpy.mockClear();
        useHasUnreadMessagesSpy.mockClear();
    });

    afterEach(() => {
        standardCleanup();
    });

    it.each([false, true])('renders identity placeholders instead of unknown metadata text while metadata is pending (compact=%s)', async (compact) => {
        const { SessionItem } = await import('./SessionItem');
        const session = createMetadataPendingSession('sess_loading');

        const screen = await renderScreen(
            <SessionItem
                session={session}
                rowViewModel={createSessionItemRowViewModel({
                    session,
                    overrides: {
                        isIdentityLoading: true,
                    },
                })}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={compact}
            />,
        );

        // Every Lines setting draws the one-line anatomy: the mark and title hold their places, no line is guessed.
        expect(screen.findByTestId('session-list-avatar-loading-sess_loading')).toBeTruthy();
        expect(screen.findByTestId('session-list-title-loading-sess_loading')).toBeTruthy();
        expect(screen.getTextContent()).not.toContain('session.untitled');
    });

    it.each([false, true])('keeps a demand-pending identity still regardless of row attention animation (enabled=%s)', async (rowAttentionAnimationEnabled) => {
        const { buildSessionListRowViewModels } = await import('./sessionListRowViewModels');
        const { Animated } = await import('react-native');
        const loopSpy = vi.spyOn(Animated, 'loop').mockReturnValue({
            start: vi.fn(),
            stop: vi.fn(),
        } as any);
        const { SessionItem } = await import('./SessionItem');
        const session = createMetadataPendingSession('sess_offscreen_loading');
        const item = { type: 'session', sessionId: session.id, serverId: 'server_a',
            storageKind: 'persisted', groupKind: 'date', groupKey: 'date' } satisfies SessionListIndexItem;
        const [rowViewModel] = buildSessionListRowViewModels({
            listItems: [item],
            reachableSessionDisplayById: new Map(),
            rowRenderableByKey: new Map([[sessionAddressKey({ serverId: 'server_a', sessionId: session.id }), session]]),
            pinnedSessionKeys: new Set(), sessionTags: {}, selectedSessionId: null,
            showServerBadge: false, showPinnedServerBadge: false,
        });
        expect(rowViewModel?.isIdentityLoading).toBe(true);
        if (!rowViewModel) throw new Error('Expected canonical pending row');

        const screen = await renderScreen(
            <SessionItem
                session={session}
                rowViewModel={rowViewModel}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
                rowAttentionAnimationEnabled={rowAttentionAnimationEnabled}
            />,
        );

        expect(screen.findByTestId('session-list-title-loading-sess_offscreen_loading')).toBeTruthy();
        expect(loopSpy).not.toHaveBeenCalled();
    });

    it.each([true, false])('waits for the title of a working Session only while its own turn runs, not a Run in the background (own turn: %s)', async (ownTurn) => {
        const { buildSessionListRowViewModels } = await import('./sessionListRowViewModels');
        const { SessionItem } = await import('./SessionItem');
        const session = createSessionListRenderableSessionFixture({
            id: 'sess_awaiting_title',
            metadata: { path: '/work/workspace-is-not-the-title' },
            // A background Run writes its own rows, so a Session nobody wrote to has them too.
            seq: 2,
            active: true,
            activeAt: Date.now(),
            ...(ownTurn ? { thinking: true, thinkingAt: Date.now() }
                : { runtimeActivityState: 'active' as const, runtimeActivityActiveCount: 1, runtimeActivityObservedAt: Date.now() }),
        });
        const item = { type: 'session', sessionId: session.id, serverId: 'server_a',
            storageKind: 'persisted', groupKind: 'date', groupKey: 'date' } satisfies SessionListIndexItem;
        const [rowViewModel] = buildSessionListRowViewModels({
            listItems: [item],
            reachableSessionDisplayById: new Map(),
            rowRenderableByKey: new Map([[sessionAddressKey({ serverId: 'server_a', sessionId: session.id }), session]]),
            pinnedSessionKeys: new Set(), sessionTags: {}, selectedSessionId: null,
            showServerBadge: false, showPinnedServerBadge: false,
        });
        if (!rowViewModel) throw new Error('Expected the projected Session row');
        const screen = await renderScreen(
            <SessionItem
                session={session}
                rowViewModel={rowViewModel}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(rowViewModel.sessionStatus?.bucket).toBe('working');
        // No title is coming from a background Run, so the row says its folder.
        expect(Boolean(screen.findByTestId('session-list-title-loading-sess_awaiting_title'))).toBe(ownTurn);
        expect(screen.getTextContent().includes('workspace-is-not-the-title')).toBe(!ownTurn);
        expect(screen.findByTestId('session-list-avatar-loading-sess_awaiting_title')).toBeNull();
    });

    it('names an untitled Session whose first turn waits on a permission instead of drawing a loading title', async () => {
        const { buildSessionListRowViewModels } = await import('./sessionListRowViewModels');
        const { SessionItem } = await import('./SessionItem');
        const session = createSessionListRenderableSessionFixture({
            id: 'sess_waiting_permission',
            metadata: { path: '/work/awaiting-permission-folder' },
            active: true,
            activeAt: Date.now(),
            hasPendingPermissionRequests: true,
            hasPendingUserActionRequests: false,
            pendingRequestObservedAt: Date.now(),
        });
        const item = { type: 'session', sessionId: session.id, serverId: 'server_a',
            storageKind: 'persisted', groupKind: 'date', groupKey: 'date' } satisfies SessionListIndexItem;
        const [rowViewModel] = buildSessionListRowViewModels({
            listItems: [item],
            reachableSessionDisplayById: new Map(),
            rowRenderableByKey: new Map([[sessionAddressKey({ serverId: 'server_a', sessionId: session.id }), session]]),
            pinnedSessionKeys: new Set(), sessionTags: {}, selectedSessionId: null,
            showServerBadge: false, showPinnedServerBadge: false,
        });
        if (!rowViewModel) throw new Error('Expected the projected Session row');
        expect(rowViewModel.sessionStatus?.bucket).toBe('needs_you');
        const screen = await renderScreen(
            <SessionItem
                session={session}
                rowViewModel={rowViewModel}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        // Waiting on its person is a settled state: the row says what it is called, it does not load.
        expect(screen.findByTestId('session-list-title-loading-sess_waiting_permission')).toBeNull();
        // Its tab and header call it by its folder, so the row does too.
        expect(screen.getTextContent()).toContain('awaiting-permission-folder');
        expect(screen.getTextContent()).not.toContain('session.untitled');
    });

    it('names an untitled Session that stopped before it got a title instead of loading forever', async () => {
        const { buildSessionListRowViewModels } = await import('./sessionListRowViewModels');
        const { SessionItem } = await import('./SessionItem');
        const session = createSessionListRenderableSessionFixture({
            id: 'sess_stopped_untitled',
            metadata: { path: '/work/check-kitchen', lifecycleState: 'stopped' },
        });
        const item = { type: 'session', sessionId: session.id, serverId: 'server_a',
            storageKind: 'persisted', groupKind: 'date', groupKey: 'date' } satisfies SessionListIndexItem;
        const [rowViewModel] = buildSessionListRowViewModels({
            listItems: [item],
            reachableSessionDisplayById: new Map(),
            rowRenderableByKey: new Map([[sessionAddressKey({ serverId: 'server_a', sessionId: session.id }), session]]),
            pinnedSessionKeys: new Set(), sessionTags: {}, selectedSessionId: null,
            showServerBadge: false, showPinnedServerBadge: false,
        });
        if (!rowViewModel) throw new Error('Expected the projected Session row');
        expect(rowViewModel.sessionStatus?.bucket).not.toBe('working');
        const screen = await renderScreen(
            <SessionItem
                session={session}
                rowViewModel={rowViewModel}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(screen.findByTestId('session-list-title-loading-sess_stopped_untitled')).toBeNull();
        expect(screen.getTextContent()).toContain('check-kitchen');
    });

    it('renders settled unknown identity instead of placeholders when metadata is unavailable', async () => {
        const { SessionItem } = await import('./SessionItem');
        const session = createMetadataUnavailableSession('sess_unavailable');

        const screen = await renderScreen(
            <SessionItem
                session={session}
                rowViewModel={createSessionItemRowViewModel({
                    session,
                    overrides: {
                        isIdentityLoading: false,
                    },
                })}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(screen.findByTestId('session-list-avatar-loading-sess_unavailable')).toBeNull();
        expect(screen.findByTestId('session-list-title-loading-sess_unavailable')).toBeNull();
        expect(screen.getTextContent()).toContain('session.untitled');
    });

    it('does not fall back to hot row hooks when a row view model is missing', async () => {
        const { SessionItem } = await import('./SessionItem');

        const screen = await renderScreen(
            // @ts-expect-error Deliberately verifies stale runtime callers cannot re-enter the removed legacy hook path.
            <SessionItem
                session={createMetadataPendingSession('sess_missing_model')}
                serverId="server_a"
                pinned={false}
                selected={false}
                compact={false}
            />,
        );

        expect(screen.findByTestId('session-list-item-sess_missing_model')).toBeNull();
        expect(useSessionListRenderableWithServerScopeSpy).not.toHaveBeenCalled();
        expect(useHasUnreadMessagesSpy).not.toHaveBeenCalled();
    });
});

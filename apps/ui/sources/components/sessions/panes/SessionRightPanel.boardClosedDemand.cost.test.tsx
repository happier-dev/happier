import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen as renderPanelScreen } from '@/dev/testkit';
import { installSessionDetailsPanelCommonModuleMocks } from './sessionDetailsPanelTestHelpers';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

const boardHasItemsEnabledCalls = vi.hoisted(() => [] as boolean[]);
const boardItemCountEnabledCalls = vi.hoisted(() => [] as boolean[]);

vi.mock('@/sync/domains/sessionSystemRecords/useSessionSystemRecordBinding', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/sessionSystemRecords/useSessionSystemRecordBinding')>();
    return {
        ...actual,
        useSessionBoardHasItems: (input: { enabled?: boolean }) => {
            if (input.enabled === true) boardHasItemsEnabledCalls.push(true);
            return null;
        },
        useSessionBoardItemCount: (input: { enabled?: boolean }) => {
            if (input.enabled === true) boardItemCountEnabledCalls.push(true);
            return null;
        },
    };
});

vi.mock('@/hooks/session/useSessionCollaborationAvailability', () => ({
    useSessionCollaborationDestinationAvailabilityState: () => 'unavailable',
    useSessionCollaborationDestinationEntryAdmitted: () => false,
}));

installSessionDetailsPanelCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            Pressable: 'Pressable',
            ActivityIndicator: 'ActivityIndicator',
            AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
            Platform: { select: () => 1 },
        });
    },
    icons: async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
});

import { installSessionPaneRuntimeTestHarness } from './sessionPaneRuntimeTestHarness';

const runtime = installSessionPaneRuntimeTestHarness({
    features: () => createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, board: { enabled: true } } } }),
});

describe('SessionRightPanel Board closed-panel demand (Piece 2 cost contract)', () => {
    beforeEach(() => {
        boardHasItemsEnabledCalls.length = 0;
        boardItemCountEnabledCalls.length = 0;
        vi.clearAllMocks();
    });

    it('issues 0 Board layout system-record reads while Board is closed, and enables them when Board opens', async () => {
        const { SessionActionRail, SessionRightSidebarProvider } = await import('./SessionRightPanel');
        const screen = await renderPanelScreen(<runtime.Wrapper />);
        await act(async () => screen.tree.update(
            <runtime.Wrapper>
                <SessionRightSidebarProvider
                    sessionId="s1"
                    scopeId="session:s1"
                    paneSurfaceScope={{ targetKind: 'session', sessionId: 's1', serverId: runtime.serverId, projectionPhase: 'current' }}
                >
                    <SessionActionRail />
                </SessionRightSidebarProvider>
            </runtime.Wrapper>,
        ));

        // Right panel closed -> 0 Board reads.
        expect(boardHasItemsEnabledCalls).toHaveLength(0);
        expect(boardItemCountEnabledCalls).toHaveLength(0);

        // Open Git tab (not Board) -> still 0 Board reads.
        await act(async () => runtime.pane.openRight({ tabId: 'git' }));
        expect(boardHasItemsEnabledCalls).toHaveLength(0);
        expect(boardItemCountEnabledCalls).toHaveLength(0);

        // Open Board tab -> Board reads activate immediately.
        await act(async () => runtime.pane.openRight({ tabId: 'board' }));
        expect(boardHasItemsEnabledCalls.length).toBeGreaterThan(0);
        expect(boardItemCountEnabledCalls.length).toBeGreaterThan(0);
    });
});

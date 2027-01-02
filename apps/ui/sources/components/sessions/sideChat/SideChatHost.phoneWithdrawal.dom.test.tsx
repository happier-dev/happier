/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const observedPaneProps: Array<{ sessionId: string; active: boolean; focused?: boolean; visible?: boolean }> = [];

vi.mock('react-native', async () => {
    const { createReactNativeWebLayoutMock } = await import('@/dev/testkit/render/measureWebLayout');
    return {
        ...(await createReactNativeWebLayoutMock()),
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
    };
});
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () => {
    const { View, ScrollView, Text } = await import('react-native');
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('@/components/sessions/panes/SessionInPane', () => ({
    SessionInPane: (props: { sessionId: string; active: boolean; focused?: boolean; visible?: boolean }) => {
        observedPaneProps.push({
            sessionId: props.sessionId,
            active: props.active,
            focused: props.focused,
            visible: props.visible,
        });
        return <PaneFixture sessionId={props.sessionId} />;
    },
}));
vi.mock('./SideChatSwitcher', () => ({
    SideChatSwitcher: ({ onClose }: { onClose: () => void }) =>
        React.createElement('button', { 'data-testid': 'mock-switcher-close', onClick: onClose }, 'Close'),
}));
vi.mock('@/sync/store/hooks', async importOriginal => {
    const lifetime = {
        scope: { serverId: 'home', accountId: 'acct-1' },
        isCurrent: () => true,
    };
    return {
        ...await importOriginal<typeof import('@/sync/store/hooks')>(),
        useActiveServerAccountScopeLifetime: () => lifetime,
        useSessionDisplayNameSource: () => null,
        useSessionSelector: () => undefined,
    };
});
vi.mock('@/components/sessions/presentation/sessionComposerPresentationTargets', () => ({
    useSideChatBodyTakenOver: () => false,
}));
vi.mock('@/components/ui/layout/useChromeSafeAreaInsets', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/ui/layout/useChromeSafeAreaInsets')>(),
    useChromeSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry', async importOriginal => ({
    ...await importOriginal<typeof import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry')>(),
    useSessionCockpitPageBottomClearance: () => 0,
}));
vi.mock('@/components/sessions/keyboardAvoidance', () => ({
    useComposerKeyboardLayout: () => ({ keyboardHeightLive: { value: 0 } }),
}));
vi.mock('./sideChatDeviceState', () => ({
    readSideChatDeviceState: () => ({ recents: [], placement: 'docked', rects: {} }),
    saveSideChatDeviceState: vi.fn(),
}));
vi.mock('./sideChatActionOwner', () => ({
    registerSideChatActionOwner: () => () => {},
}));
vi.mock('./useSideChatSwitcherShortcut', () => ({
    useSideChatSwitcherShortcut: () => {},
}));

import { SideChatHost } from './SideChatHost';
import { SideChatContext } from './SideChatProvider';
import type { SideChatPresentation } from './sideChatPresentation';
import { ReportComposerBottomSheetHeightContext } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardContext';

function PaneFixture({ sessionId }: { sessionId: string }) {
    const reportHeight = React.useContext(ReportComposerBottomSheetHeightContext);
    return <div data-testid={`pane-${sessionId}`}>
        <button data-testid="picker-open" onClick={() => reportHeight?.(300)}>Open picker</button>
        <button data-testid="picker-close" onClick={() => reportHeight?.(0)}>Close picker</button>
    </div>;
}

describe('SideChatHost phone switcher withdrawal (F-R2)', () => {
    it('withdraws SessionInPane visibility and focus while the phone switcher is open and restores them on close', async () => {
        observedPaneProps.length = 0;
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        let presentation: SideChatPresentation | null = null;
        let toggleSwitcher: ((anchor: React.RefObject<unknown>) => void) | null = null;

        function CaptureContext() {
            const ctx = React.useContext(SideChatContext);
            presentation = ctx?.presentation ?? null;
            toggleSwitcher = ctx?.toggleSwitcher ?? null;
            return null;
        }

        try {
            await act(async () => {
                root.render(
                    <SideChatHost enabled>
                        <CaptureContext />
                    </SideChatHost>,
                );
            });
            expect(presentation).not.toBeNull();

            await act(async () => {
                presentation!.open({ serverId: 'home', sessionId: 'phone-session-1' });
            });
            const beforeSwitcher = observedPaneProps.at(-1);
            expect(beforeSwitcher).toMatchObject({
                sessionId: 'phone-session-1',
                active: true,
                visible: true,
                focused: true,
            });

            const sheet = container.querySelector<HTMLElement>('[data-testid="side-chat-sheet"]')!;
            const restingBottom = getComputedStyle(sheet).bottom;
            const restingHeight = getComputedStyle(sheet).height;
            const grips = () => sheet.querySelectorAll('[data-testid="side-chat-sheet-grabber"]').length;
            expect(grips()).toBe(1);
            await act(async () => sheet.querySelector<HTMLButtonElement>('[data-testid="picker-open"]')!.click());
            expect(getComputedStyle(sheet).bottom).toBe('300px');
            // L484: the chat keeps its height above the picker, and only the picker's own sheet has a grip.
            expect(getComputedStyle(sheet).height).toBe(restingHeight);
            expect(grips()).toBe(0);
            await act(async () => sheet.querySelector<HTMLButtonElement>('[data-testid="picker-close"]')!.click());
            expect(getComputedStyle(sheet).bottom).toBe(restingBottom);
            expect(grips()).toBe(1);

            // Open the phone switcher: sheet stays mounted (detent/draft retained) but withdraws visibility & focus.
            await act(async () => {
                toggleSwitcher!({ current: null });
            });
            const whileWithdrawn = observedPaneProps.at(-1);
            expect(whileWithdrawn).toMatchObject({
                sessionId: 'phone-session-1',
                active: true,
                visible: false,
                focused: false,
            });

            // Close the phone switcher: visibility & focus restore on the same mounted sheet.
            const closeBtn = container.querySelector<HTMLButtonElement>('[data-testid="mock-switcher-close"]');
            expect(closeBtn).not.toBeNull();
            await act(async () => {
                closeBtn!.click();
            });
            const afterClose = observedPaneProps.at(-1);
            expect(afterClose).toMatchObject({
                sessionId: 'phone-session-1',
                active: true,
                visible: true,
                focused: true,
            });
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
});

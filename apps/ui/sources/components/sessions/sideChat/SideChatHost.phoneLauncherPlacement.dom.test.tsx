/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const viewport = vi.hoisted(() => ({ width: 390, height: 844, scale: 1, fontScale: 1 }));

vi.mock('react-native', async () => ({
    ...await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
    useWindowDimensions: () => viewport,
}));
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () => {
    const { View, ScrollView, Text } = await import('react-native');
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});
vi.mock('@/components/sessions/panes/SessionInPane', () => ({ SessionInPane: () => null }));
vi.mock('./SideChatSwitcher', () => ({
    SideChatSwitcher: ({ onClose }: { onClose: () => void }) =>
        React.createElement('button', { 'data-testid': 'mock-switcher-close', onClick: onClose }, 'Close'),
}));
vi.mock('@/sync/store/hooks', () => {
    const lifetime = {
        scope: { serverId: 'home', accountId: 'acct-1' },
        isCurrent: () => true,
    };
    return {
        useActiveServerAccountScopeLifetime: () => lifetime,
        useSessionDisplayNameSource: () => null,
        useSessionSelector: () => undefined,
    };
});
vi.mock('@/components/sessions/presentation/sessionComposerPresentationTargets', () => ({
    useSideChatBodyTakenOver: () => false,
}));
vi.mock('@/components/ui/layout/useChromeSafeAreaInsets', () => ({
    useChromeSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry', () => ({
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
import { SideChatTitleRowLauncherSlot } from './sideChatLauncherReserve';

const LAUNCHER = '[data-testid="side-chat-launcher"]';

async function withHost(width: number, page: React.ReactNode, check: (container: HTMLElement, render: (next: React.ReactNode) => Promise<void>) => Promise<void>) {
    viewport.width = width;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const render = (next: React.ReactNode) => act(async () => root.render(<SideChatHost enabled>{next}</SideChatHost>));
    try {
        await render(page);
        await check(container, render);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
}

// R4-11: on a phone page with no bar the launcher floated over the scrolling page. A title row that offers it a place
// holds it in flow; without one it floats.
describe('SideChatHost phone launcher placement', () => {
    const titleRow = <div data-testid="page"><SideChatTitleRowLauncherSlot testID="title-row-slot" spacerWidthPx={22} /></div>;

    it('stands the one launcher in a page title row that holds a place for it, and floats it otherwise', async () => {
        await withHost(390, titleRow, async (container, render) => {
            expect(container.querySelectorAll(LAUNCHER)).toHaveLength(1);
            expect(container.querySelector('[data-testid="title-row-slot"]')!.querySelectorAll(LAUNCHER)).toHaveLength(1);

            await render(<div data-testid="page" />);
            expect(container.querySelectorAll(LAUNCHER)).toHaveLength(1);
            expect(container.querySelector('[data-testid="page"]')!.querySelectorAll(LAUNCHER)).toHaveLength(0);
        });
    });

    it('never stands it in a page title row on a desktop window', async () => {
        await withHost(1440, titleRow, async (container) => {
            expect(container.querySelectorAll(LAUNCHER)).toHaveLength(1);
            expect(container.querySelector('[data-testid="title-row-slot"]')!.querySelectorAll(LAUNCHER)).toHaveLength(0);
        });
    });
});

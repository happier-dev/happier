/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

const viewport = vi.hoisted(() => ({ width: 390, height: 844, scale: 1, fontScale: 1 }));
const resizeListeners = vi.hoisted(() => new Set<() => void>());
const safeArea = vi.hoisted(() => ({ top: 0, right: 0, bottom: 0, left: 0 }));

vi.mock('react-native', async () => ({
    ...await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
    useWindowDimensions: () => {
        const width = React.useSyncExternalStore(
            (listener) => { resizeListeners.add(listener); return () => { resizeListeners.delete(listener); }; },
            () => viewport.width,
        );
        return { ...viewport, width };
    },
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
vi.mock('@/components/ui/layout/useChromeSafeAreaInsets', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/ui/layout/useChromeSafeAreaInsets')>(),
    useChromeSafeAreaInsets: () => safeArea,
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

import { Platform } from 'react-native';
import { VisibleModalIdContext } from '@/modal/context/ModalContentIdContext';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { HorizontalSafeAreaProvider } from '@/components/navigation/safeArea/HorizontalSafeArea';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { SideChatHost } from './SideChatHost';
import { SideChatTitleRowLauncherSlot, SideChatTitleStripLauncherSlot, useSideChatLauncherReservePx } from './sideChatLauncherReserve';
import { PhoneTabNavRowLine, PhoneTabNavRowProvider } from '@/components/navigation/shell/phoneTabNavRow';

const LAUNCHER = '[data-testid="side-chat-launcher"]';

const resize = (width: number) => act(async () => {
    viewport.width = width;
    for (const listener of [...resizeListeners]) listener();
});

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

    // DG-18: every phone main screen opens on the tab shell's nav row, which scrolls with the page; the launcher
    // floated in the room the row left for it and so hung over the cards once the page scrolled.
    it('stands it in the phone tab shell nav row every main screen opens on', async () => {
        const mainScreen = <PhoneTabNavRowProvider leading={<span>Home</span>} trailing={<span>Avatar</span>}>
            <PhoneTabNavRowLine testID="nav-row" />
        </PhoneTabNavRowProvider>;
        await withHost(390, mainScreen, async (container) => {
            expect(container.querySelectorAll(LAUNCHER)).toHaveLength(1);
            expect(container.querySelector('[data-testid="nav-row"]')!.querySelectorAll(LAUNCHER)).toHaveLength(1);
        });
    });

    // PATCH-CHECK p192: Home in the tab shell draws the nav row above its own page header, and both offer a place. The
    // row that doesn't hold the launcher keeps no room for it: an empty reserve is DG-18's gap in another row.
    it('keeps no room in a row that offers a place while another row holds the launcher', async () => {
        const twoRows = <div data-testid="page">
            <SideChatTitleRowLauncherSlot testID="upper-slot" spacerWidthPx={22} />
            <SideChatTitleRowLauncherSlot testID="lower-slot" spacerWidthPx={22} />
        </div>;
        await withHost(390, twoRows, async (container) => {
            expect(container.querySelectorAll(LAUNCHER)).toHaveLength(1);
            const slots = container.querySelectorAll('[data-testid="upper-slot"], [data-testid="lower-slot"]');
            expect(slots).toHaveLength(1);
            expect(slots[0]!.querySelectorAll(LAUNCHER)).toHaveLength(1);
        });
    });

    // A screen behind the front one stays mounted and shows during a swipe back: if its row dropped the room while the
    // front page's row held the launcher, its other controls would jump when it got the launcher back.
    it('keeps the room in a row on an unfocused screen while the focused screen holds the launcher', async () => {
        const screen = (tabId: string, focused: boolean) => <DestinationInstanceContext.Provider key={tabId} value={{
            tabId, ref: { kind: 'home', params: {} }, pathname: '/', visible: true, focused, isFocused: () => focused,
        }}>
            <SideChatTitleRowLauncherSlot testID={`${tabId}-slot`} spacerWidthPx={22} />
        </DestinationInstanceContext.Provider>;
        const screens = (front: 'behind' | 'front') => <div data-testid="page">
            {screen('behind', front === 'behind')}{screen('front', front === 'front')}
        </div>;
        await withHost(390, screens('front'), async (container, render) => {
            const slot = (tabId: string) => container.querySelector<HTMLElement>(`[data-testid="${tabId}-slot"]`)!;
            expect(slot('front').querySelectorAll(LAUNCHER)).toHaveLength(1);
            expect(slot('behind').querySelectorAll(LAUNCHER)).toHaveLength(0);
            expect(getComputedStyle(slot('behind')).width).toBe('22px');

            await render(screens('behind'));
            expect(slot('behind').querySelectorAll(LAUNCHER)).toHaveLength(1);
            expect(getComputedStyle(slot('front')).width).toBe('22px');
        });
    });

    // At 200 % zoom a desktop window is 640 px wide and still draws its title strip: the launcher floated over Voice.
    it('stands it in the title strip whenever the window draws one, however narrow', async () => {
        const strip = <><SideChatTitleStripLauncherSlot />{titleRow}</>;
        await withHost(640, strip, async (container) => {
            expect(container.querySelectorAll(LAUNCHER)).toHaveLength(1);
            expect(container.querySelector('[data-testid="side-chat-launcher-slot"]')!.querySelectorAll(LAUNCHER)).toHaveLength(1);
        });
    });

    // The shell keeps its title strip mounted, hidden, when a window narrows to a phone's width: the launcher stayed in it.
    it('leaves a title strip that is hidden and returns when it shows again', async () => {
        const page = (shown: boolean) => <>
            <RetainedPanelSurface isActive={shown}><SideChatTitleStripLauncherSlot /></RetainedPanelSurface>
            {titleRow}
        </>;
        await withHost(1440, page(true), async (container, render) => {
            const inStrip = () => container.querySelectorAll(`[data-testid="side-chat-launcher-slot"] ${LAUNCHER}`).length;
            expect(inStrip()).toBe(1);

            await resize(390);
            await render(page(false));
            expect(container.querySelectorAll(LAUNCHER)).toHaveLength(1);
            expect(container.querySelector('[data-testid="title-row-slot"]')!.querySelectorAll(LAUNCHER)).toHaveLength(1);

            await resize(1440);
            await render(page(true));
            expect(container.querySelectorAll(LAUNCHER)).toHaveLength(1);
            expect(inStrip()).toBe(1);
        });
    });

    // A phone held sideways is as wide as a small desktop window but draws no title strip: the launcher floated over
    // the header's last control, which kept no room for it.
    it.each([[390, false, true], [844, false, true], [1440, true, false]])(
        'keeps room for the launcher at %i px only where no title strip holds it', async (width, strip, room) => {
            function HeaderEnd() { return <div data-testid="header-end">{useSideChatLauncherReservePx()}</div>; }
            await withHost(width, <>{strip ? <SideChatTitleStripLauncherSlot /> : null}<HeaderEnd /></>, async (container) => {
                expect(container.querySelectorAll(LAUNCHER)).toHaveLength(1);
                expect(Number(container.querySelector('[data-testid="header-end"]')!.textContent) > 0).toBe(room);
            });
        });

    // Settings draws its own sheets below the launcher's layer on a device: it stood on a Share sheet's close button.
    it('takes the floating launcher off a sheet on a device and brings it back after', async () => {
        const shown = (container: HTMLElement) => {
            for (let node = container.querySelector<HTMLElement>(LAUNCHER); node; node = node.parentElement) {
                if (getComputedStyle(node).display === 'none') return false;
            }
            return container.querySelector(LAUNCHER) !== null;
        };
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const render = (dialog: string | null, page: React.ReactNode) => act(async () => root.render(
            <VisibleModalIdContext.Provider value={dialog}><SideChatHost enabled>{page}</SideChatHost></VisibleModalIdContext.Provider>));
        const web = Platform.OS;
        viewport.width = 390;
        Platform.OS = 'android';
        try {
            await render(null, <div />);
            expect(shown(container)).toBe(true);
            await render('share-sheet', <div />);
            expect(shown(container)).toBe(false);
            await render(null, <div />);
            expect(shown(container)).toBe(true);
            await render('share-sheet', titleRow);
            expect(shown(container), 'in a title row it lies under the sheet with its page').toBe(true);
        } finally {
            Platform.OS = web;
            await act(async () => root.unmount());
            container.remove();
        }
    });

    // An iPhone held sideways: the App's root keeps the page column inside the side insets, and the launcher added them
    // a second time, so it lay on the header's own button.
    it('keeps the side inset of a phone held sideways once', async () => {
        const launcherRight = async (padded: boolean) => {
            let right: string | undefined;
            const container = document.createElement('div');
            const host = createRoot(container);
            try {
                await act(async () => host.render(<HorizontalSafeAreaProvider value={{ left: 62, right: 62, padded }}>
                    <SideChatHost enabled><div /></SideChatHost>
                </HorizontalSafeAreaProvider>));
                for (let node = container.querySelector<HTMLElement>(LAUNCHER); node && !right; node = node.parentElement) right = node.style.right || undefined;
            } finally {
                await act(async () => host.unmount());
            }
            return Number.parseFloat(right ?? 'NaN');
        };
        viewport.width = 874;
        Object.assign(safeArea, { left: 62, right: 62 });
        try {
            const inside = await launcherRight(true);
            expect(inside).toBeLessThan(62);
            expect(await launcherRight(false)).toBe(inside + 62);
        } finally {
            Object.assign(safeArea, { left: 0, right: 0 });
        }
    });

    it('never stands it in a page title row on a desktop window', async () => {
        await withHost(1440, titleRow, async (container) => {
            expect(container.querySelectorAll(LAUNCHER)).toHaveLength(1);
            expect(container.querySelector('[data-testid="title-row-slot"]')!.querySelectorAll(LAUNCHER)).toHaveLength(0);
        });
    });
});

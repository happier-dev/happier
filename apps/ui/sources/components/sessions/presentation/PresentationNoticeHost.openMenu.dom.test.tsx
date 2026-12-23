/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

const viewport = { width: 1440, height: 900 };
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View: Host, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return createReanimatedModuleMock({ hostComponents: { View: Host, ScrollView, Text } });
});
installPopoverCommonModuleMocks({
    reactNative: async () => ({
        ...(await vi.importActual<typeof import('react-native-web')>('react-native-web')),
        // Window size is the boundary; placement, portals and the notice's own docking stay real.
        useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
        Dimensions: { get: () => ({ ...viewport, scale: 1, fontScale: 1 }), addEventListener: () => ({ remove: () => {} }) },
    }),
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { Popover } = await import('@/components/ui/popover/Popover');
const { View } = await import('react-native');
const { PresentationNoticeHost } = await import('./PresentationNoticeHost');
const { publishPresentationNotice, retirePresentationNotice } = await import('./presentationNotices');
const { SessionCockpitChromeRegistryProvider, useReportSessionCockpitComposerChromeHeight } =
    await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');

afterEach(() => {
    retirePresentationNotice();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const noticeBottom = () => Number.parseFloat(document.querySelector<HTMLElement>('[data-testid="presentation-notice-stack"]')!.style.bottom);

it.each([
    { menu: 'with room above it', top: 500, height: 380, card: null, stands: 'above the menu' },
    { menu: 'that reaches the top of the window from a docked card', top: 0, height: 520, card: { y: 500, height: 380 }, stands: 'under the menu' },
    { menu: 'as tall as the window', top: 0, height: 900, card: null, stands: 'in place' },
])('steps aside for an open menu $menu and keeps its Undo working while the menu is open', async ({ top, height, card, stands }) => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.dataset.testid === 'plus') return new DOMRect(700, 880, 32, 20);
        return this.querySelector('[data-menu]') ? new DOMRect(700, top, 280, height) : new DOMRect(700, 880, 40, 20);
    });
    const undo = vi.fn();
    const onRequestClose = vi.fn();
    function DockedCard() {
        const report = useReportSessionCockpitComposerChromeHeight(card !== null);
        React.useEffect(() => { if (card) report(0, 0, 0, { x: 400, width: 700, centred: false, ...card }); }, [report]);
        return null;
    }
    function Page({ open }: Readonly<{ open: boolean }>) {
        const anchor = React.useRef<React.ComponentRef<typeof View>>(null);
        return <SessionCockpitChromeRegistryProvider>
            <DockedCard />
            <View ref={anchor} testID="plus" />
            <Popover open={open} anchorRef={anchor} placement="top" backdrop={false} portal={{ web: true }} onRequestClose={onRequestClose}>
                {() => <div data-menu="">Run a workflow</div>}
            </Popover>
            <PresentationNoticeHost />
        </SessionCockpitChromeRegistryProvider>;
    }
    try {
        publishPresentationNotice({ key: 'k', message: 'Moved', severity: 'info', sticky: true, undo: { label: 'Undo', run: undo } });
        await act(async () => { root.render(<Page open={false} />); await vi.advanceTimersByTimeAsync(400); });
        const resting = noticeBottom();
        await act(async () => { root.render(<Page open />); await vi.advanceTimersByTimeAsync(400); });
        if (stands === 'above the menu') expect(noticeBottom()).toBeGreaterThan(viewport.height - top);
        else if (stands === 'under the menu') expect(noticeBottom()).toBeLessThan(viewport.height - top - height);
        else expect(noticeBottom()).toBe(resting);

        // A finger on Undo runs it at once: the press belongs to the notice, not to closing the menu.
        const control = document.querySelector<HTMLElement>('[data-testid="current-session-presentation-notice-undo"]')!;
        const press = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
        Object.defineProperty(press, 'pointerType', { value: 'touch' });
        await act(async () => { control.dispatchEvent(press); control.click(); });
        expect(undo).toHaveBeenCalledOnce();
        expect(onRequestClose).not.toHaveBeenCalled();
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

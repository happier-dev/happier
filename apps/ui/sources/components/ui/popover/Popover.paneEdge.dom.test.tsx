/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installPopoverCommonModuleMocks } from './popoverTestHelpers';

// DBW-PAGES-1212 p86 (desktop web 1440×900): the Workbench Filter, left of the middle of its page but right of the
// middle of the window, opened leftward over the page's own table rail.
const viewport = vi.hoisted(() => ({ width: 1440, height: 900 }));
installPopoverCommonModuleMocks({
    reactNative: async () => ({
        ...(await vi.importActual<typeof import('react-native-web')>('react-native-web')),
        // Physical dimensions are the boundary; placement, portals and the pane owners stay real.
        useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
        Dimensions: {
            get: () => ({ ...viewport, scale: 1, fontScale: 1 }),
            addEventListener: () => ({ remove: () => {} }),
        },
    }),
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Collect the real owner graph before interaction deadlines begin.
await import('@/sync/syncEngine');
const { Popover } = await import('./Popover');
const { PopoverBoundaryProvider } = await import('./PopoverBoundary');
const { DestinationContentRegion } = await import('@/components/appShell/panes/DestinationContentRegion');
const { MultiPaneHost } = await import('@/components/ui/panels/MultiPaneHost');
const { View } = await import('react-native');

const PAGE = { x: 320, width: 1072 };
const MENU_WIDTH = 303;

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
    await cleanup?.();
    cleanup = null;
    vi.restoreAllMocks();
});

let openMenu: () => void = () => {};
function AutoMenu() {
    const anchor = React.useRef<React.ComponentRef<typeof View>>(null);
    const [open, setOpen] = React.useState(false);
    openMenu = () => setOpen(true);
    return <>
        <View ref={anchor} testID="filter" />
        <Popover open={open} anchorRef={anchor} placement="bottom" gap={0} maxWidthCap={MENU_WIDTH} maxHeightCap={300}
            portal={{ web: true, matchAnchorWidth: false, anchorAlign: 'auto' }} onRequestClose={() => {}}>
            {() => <div>Filters</div>}
        </Popover>
    </>;
}

/** The edge the menu hangs from, for a trigger at `trigger` and the window rects the layout gave each pane. */
async function openEdge(trigger: Readonly<{ x: number; width: number }>, panes: Readonly<Record<string, Readonly<{ x: number; width: number }>>>,
    node: React.ReactElement, checkScrollReads = false): Promise<'start' | 'end'> {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanup = async () => { await act(async () => root.unmount()); container.remove(); };
    // jsdom has no layout: each pane's window rect is the measured boundary.
    let anchorY = 200;
    let anchorReads = 0;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.dataset.testid === 'filter') {
            anchorReads += 1;
            return new DOMRect(trigger.x, anchorY, trigger.width, 32);
        }
        const pane = panes[this.dataset.testid ?? ''] ?? panes[this.getAttribute('aria-label') ?? ''];
        if (pane) return new DOMRect(pane.x, 0, pane.width, viewport.height);
        return new DOMRect(0, 0, MENU_WIDTH, 120);
    });
    await act(async () => root.render(node));
    // The page is up before a person presses its trigger.
    await act(async () => openMenu());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
    const panel = document.querySelector<HTMLElement>('[id^="popover-"]');
    expect(panel?.style.opacity).toBe('1');
    const left = Number.parseFloat(panel!.style.left);
    expect([trigger.x, trigger.x + trigger.width - MENU_WIDTH]).toContain(left);
    if (checkScrollReads) {
        const previousTop = Number.parseFloat(panel!.style.top);
        anchorReads = 0;
        anchorY -= 40;
        await act(async () => {
            container.dispatchEvent(new Event('scroll'));
            await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
        });
        await vi.waitFor(() => {
            const moved = document.querySelector<HTMLElement>('[id^="popover-"]');
            expect(Number.parseFloat(moved!.style.top)).toBe(previousTop - 40);
        });
        expect(anchorReads).toBe(1);
    }
    return left === trigger.x ? 'start' : 'end';
}

const FILTER = { x: 740, width: 80 };

describe('Popover: an auto-aligned popover faces the open side of the pane it was opened in', () => {
    it('opens a page\'s menu away from the page\'s own rail, though the window has more room on that side', async () => {
        const { t } = await import('@/text');
        expect(await openEdge(FILTER, { [t('settingsKeyboard.paneRegions.main')]: PAGE },
            <DestinationContentRegion><AutoMenu /></DestinationContentRegion>, true)).toBe('start');
    });

    it('measures the column the trigger stands in when the page docks a pane beside it', async () => {
        const { t } = await import('@/text');
        // The page column ends at 860: more of it lies left of the trigger, however wide the page around it is.
        expect(await openEdge(FILTER, {
            [t('settingsKeyboard.paneRegions.main')]: PAGE,
            'multi-pane-main-column': { x: 320, width: 540 },
        }, <DestinationContentRegion><MultiPaneHost
            main={<AutoMenu />} rightPane={null} detailsPane={<span>Details</span>}
            layout={{ main: 'docked', kind: 'twoPane', right: 'hidden', details: 'docked' }}
            rightDockWidthPx={340} detailsDockWidthPx={532}
            onCloseRight={() => {}} onCloseDetails={() => {}}
            onCommitRightDockWidthPx={() => {}} onCommitDetailsDockWidthPx={() => {}}
        /></DestinationContentRegion>)).toBe('end');
    });

    it('keeps to a panel that bounds its menus inside the page', async () => {
        const { t } = await import('@/text');
        function Panel() {
            const panel = React.useRef<React.ComponentRef<typeof View>>(null);
            return <View ref={panel} testID="panel"><PopoverBoundaryProvider boundaryRef={panel}><AutoMenu /></PopoverBoundaryProvider></View>;
        }
        expect(await openEdge(FILTER, { [t('settingsKeyboard.paneRegions.main')]: PAGE, panel: { x: 400, width: 460 } },
            <DestinationContentRegion><Panel /></DestinationContentRegion>)).toBe('end');
    });

    it('faces the window where no pane is declared', async () => {
        expect(await openEdge(FILTER, {}, <AutoMenu />)).toBe('end');
    });
});

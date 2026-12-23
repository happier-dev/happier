/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installPopoverCommonModuleMocks } from './popoverTestHelpers';

const viewport = vi.hoisted(() => ({ width: 1440, height: 1000 }));
installPopoverCommonModuleMocks({
    reactNative: async () => ({
        ...await vi.importActual<typeof import('react-native-web')>('react-native-web'),
        // Physical dimensions are the boundary; placement, portals, sheet and motion stay real.
        useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
        Dimensions: {
            get: () => ({ ...viewport, scale: 1, fontScale: 1 }),
            addEventListener: () => ({ remove: () => {} }),
        },
    }),
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { Popover } = await import('./Popover');
const { resolvePressTriggerAnchor } = await import('./resolvePointerMenuAnchor');
const { View } = await import('react-native');

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); viewport.width = 1440; viewport.height = 1000; });

describe('Popover responsive placement lifecycle', () => {
    it('remeasures its anchor and content after a desktop → sheet → desktop round trip before exposing the panel', async () => {
        vi.useFakeTimers();
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        let anchorX = 100;
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            return this.dataset.testid === 'responsive-trigger'
                ? new DOMRect(anchorX, 200, 160, 40)
                : new DOMRect(0, 0, 360, 300);
        });
        function Harness() {
            const [open, setOpen] = React.useState(false);
            const anchor = React.useRef<React.ComponentRef<typeof View>>(null);
            return <>
                <View ref={anchor} testID="responsive-trigger"><button onClick={() => setOpen(true)}>Options</button></View>
                <Popover open={open} anchorRef={anchor} phonePresentation="sheet" accessibilityLabel="Options"
                    placement="bottom" maxHeightCap={400} maxWidthCap={360}
                    portal={{ web: true, matchAnchorWidth: false }} onRequestClose={() => setOpen(false)}>
                    {() => <button data-testid="responsive-done" onClick={() => setOpen(false)}>Done</button>}
                </Popover>
            </>;
        }
        const portal = () => document.querySelector<HTMLElement>('[id^="popover-"]')!;
        const settled = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(200); }); };
        const checkPlacement = () => {
            const panel = portal();
            expect(panel.style.opacity).toBe('1');
            expect(Number.parseFloat(panel.style.left)).toBe(anchorX);
            const top = Number.parseFloat(panel.style.top);
            expect(top).toBe(248);
            expect(top).toBeGreaterThanOrEqual(0);
            expect(top + 300).toBeLessThanOrEqual(viewport.height);
        };
        try {
            await act(async () => { root.render(<Harness />); });
            await act(async () => { container.querySelector('button')!.click(); });
            await settled();
            checkPlacement();
            viewport.width = 390; viewport.height = 844;
            await act(async () => { root.render(<Harness />); });
            await settled();
            expect(document.querySelector('[role="dialog"]')).not.toBeNull();
            expect(portal()).toBeNull();
            // Responsive reflow moved the same opener. The synchronous layout publication
            // must expose its new coordinates without waiting for another frame.
            anchorX = 1000;
            viewport.width = 1440; viewport.height = 1000;
            await act(async () => { root.render(<Harness />); });
            checkPlacement();
            await settled();
            checkPlacement();
            await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="responsive-done"]')!.click(); });
            await settled();
            expect(portal()).toBeNull();
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('stays at the control it was pressed from when a reflow replaces that control, and inside the window when it is gone', async () => {
        vi.useFakeTimers();
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        // The Share button of a wide page header, of a narrower one, and no Share button at all.
        const openerRects: Record<number, DOMRect> = { 1440: new DOMRect(1266, 54, 76, 28), 900: new DOMRect(300, 54, 76, 28) };
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (!this.isConnected) return new DOMRect(0, 0, 0, 0);
            return this.dataset.testid === 'page-share' ? openerRects[viewport.width]! : new DOMRect(0, 0, 464, 500);
        });
        function Harness() {
            const [anchor, setAnchor] = React.useState<ReturnType<typeof resolvePressTriggerAnchor>>(undefined);
            return <>
                {viewport.width in openerRects
                    ? <button key={viewport.width} data-testid="page-share" onClick={event => setAnchor(resolvePressTriggerAnchor(event))}>Share</button>
                    : null}
                <Popover open={anchor !== undefined} onRequestClose={() => setAnchor(undefined)} anchor={anchor} backdrop={false} accessibilityLabel="Share" fit="shift"
                    placement="bottom" maxHeightCap={600} maxWidthCap={480} edgePadding={8}
                    portal={{ web: { target: 'body' }, matchAnchorWidth: false, anchorAlign: 'auto' }}>
                    {({ maxHeight }) => <div data-testid="share-body" data-max-height={maxHeight} />}
                </Popover>
            </>;
        }
        const resizeTo = async (width: number, height: number) => {
            viewport.width = width; viewport.height = height;
            await act(async () => { root.render(<Harness />); });
            await act(async () => { window.dispatchEvent(new Event('resize')); await vi.advanceTimersByTimeAsync(400); });
        };
        const panel = () => document.querySelector<HTMLElement>('[id^="popover-"]')!;
        const left = () => Number.parseFloat(panel().style.left);
        const roomForBody = () => Number(document.querySelector<HTMLElement>('[data-testid="share-body"]')!.dataset.maxHeight);
        try {
            await act(async () => { root.render(<Harness />); });
            await act(async () => { container.querySelector('button')!.click(); await vi.advanceTimersByTimeAsync(400); });
            const opened = { left: left(), room: roomForBody() };
            expect(opened.left).toBeGreaterThan(720);
            await resizeTo(900, 400);
            expect(left()).toBeLessThan(400);
            expect(roomForBody()).toBeLessThan(opened.room);
            await resizeTo(1440, 1000);
            expect({ left: left(), room: roomForBody() }).toEqual(opened);
            await resizeTo(800, 400);
            expect(left()).toBeGreaterThanOrEqual(0);
            expect(left() + 464).toBeLessThanOrEqual(800);
            expect(roomForBody()).toBeLessThanOrEqual(400);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
});

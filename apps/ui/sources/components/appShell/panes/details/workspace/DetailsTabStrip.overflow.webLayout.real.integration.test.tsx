// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Pressable, View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import type { DetailsTabState } from './detailsWorkspaceTypes';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// Measure the shared fade's placement through a web host for the gradient paint boundary.
vi.mock('expo-linear-gradient', async () => {
    const { View: WebView } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { LinearGradient: ({ style }: React.ComponentProps<typeof WebView>) => <WebView testID="edge-fade" style={style} /> };
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());

installWebLayoutBridge({ sizeChangesOnly: true });

const { DetailsTabStrip } = await import('./DetailsTabStrip');

const tabs = ['elm', 'blue', 'copper', 'cedar', 'amber'].map((key): DetailsTabState => ({
    key, kind: 'file', title: key + '.txt', resource: { path: key + '.txt' }, isPinned: true, isPreview: false,
}));
const noop = () => {};
const pane = { setActiveDetailsTab: noop, pinDetailsTab: noop, unpinDetailsTab: noop, closeDetailsTab: noop };
const viewport = { width: 1440, height: 900 };
const DirectionalView = View as React.ComponentType<React.ComponentProps<typeof View> & { dir: 'ltr' | 'rtl' }>;

async function withStrip(
    direction: 'ltr' | 'rtl',
    doubleText: boolean,
    check: (fixture: {
        draw: (active: string, entries?: readonly DetailsTabState[]) => Promise<void>;
        measure: () => ReturnType<typeof measureWebLayout>;
        scroller: () => HTMLElement;
    }) => Promise<void>,
) {
    const host = document.createElement('div');
    const textScale = document.createElement('style');
    textScale.textContent = doubleText ? '[role="tab"] [style*="font-size"] { font-size: 24px !important; }' : '';
    document.head.appendChild(textScale);
    document.body.appendChild(host);
    const root = createRoot(host);
    // jsdom provides neither element scrolling nor client widths. Chromium supplies the measured
    // widths and clamps the replayed offsets to its own scrolling range.
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.offsetWidth;
    });
    const previousScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scroll');
    Object.defineProperty(HTMLElement.prototype, 'scroll', {
        configurable: true,
        value(this: HTMLElement, options: ScrollToOptions) {
            if (options.left === undefined) return;
            const extent = Math.max(0, this.scrollWidth - this.clientWidth);
            const left = direction === 'rtl'
                ? Math.min(0, Math.max(-extent, options.left))
                : Math.max(0, Math.min(extent, options.left));
            if (left === this.scrollLeft) return;
            this.scrollLeft = left;
            this.dispatchEvent(new Event('scroll'));
        },
    });
    const draw = (activeTabKey: string, entries: readonly DetailsTabState[] = tabs) => act(async () => {
        root.render(
            <View style={{ marginLeft: 859, width: 532 }}>
                <DirectionalView dir={direction} style={{ flexDirection: 'row', alignItems: 'center', height: 36, gap: 2 }}>
                    <DetailsTabStrip pane={pane}
                        group={{ id: 'group:1', tabs: entries, tabKeys: entries.map(tab => tab.key), activeTabKey, isFocused: true }}
                        testIds={{ tab: key => 'tab-' + key, tabClose: key => 'close-' + key }} />
                    <Pressable testID="pane-actions" accessibilityLabel="Pane actions" style={{ width: 92, height: 32 }} />
                </DirectionalView>
            </View>,
        );
    });
    const scroller = () => host.querySelector<HTMLElement>('[role="presentation"]')!;
    const measure = () => {
        scroller().dataset.testid = 'scroll-viewport';
        return measureWebLayout(host, { viewport, texts: ['amber.txt'], settle: replay => act(replay) });
    };
    try {
        await check({ draw, measure, scroller });
    } finally {
        await act(async () => root.unmount());
        host.remove();
        textScale.remove();
        clientWidth.mockRestore();
        if (previousScroll) Object.defineProperty(HTMLElement.prototype, 'scroll', previousScroll);
        else Reflect.deleteProperty(HTMLElement.prototype, 'scroll');
    }
}

function expectVisible(layout: Awaited<ReturnType<typeof measureWebLayout>>, key: string, direction: 'ltr' | 'rtl') {
    const tab = layout.rect('tab-' + key);
    const close = layout.rect('close-' + key);
    const actions = layout.rect('pane-actions');
    const strip = layout.rect('scroll-viewport');
    // Chromium rounds the scroll offset to CSS pixels while the tab edges can be fractional.
    expect(Math.min(tab.left, close.left), key + ' begins inside the scrollable strip').toBeGreaterThanOrEqual(strip.left - 1);
    expect(Math.max(tab.right, close.right), key + ' ends before the strip clip').toBeLessThanOrEqual(strip.right + 1);
    if (direction === 'ltr') expect(strip.right).toBeLessThanOrEqual(actions.left);
    else expect(strip.left).toBeGreaterThanOrEqual(actions.right);
    expect(tab.receivesPointer).toBe(true);
    expect(close.receivesPointer).toBe(true);
    expect(actions.receivesPointer).toBe(true);
}

function expectFade(layout: Awaited<ReturnType<typeof measureWebLayout>>, edge: 'left' | 'right') {
    const fade = layout.rect('edge-fade');
    expect(fade[edge]).toBeCloseTo(layout.rect('scroll-viewport')[edge], 0);
    expect(fade.width).toBeGreaterThan(0);
    expect(fade.receivesPointer).toBe(false);
}

async function scrollToStart(scroller: HTMLElement) {
    await act(async () => {
        scroller.scrollLeft = 0;
        scroller.dispatchEvent(new Event('scroll'));
    });
}

it('keeps restored, selected and newly added Details tabs reachable without taking over manual scrolling', async () => {
    await withStrip('ltr', false, async ({ draw, measure, scroller }) => {
        await draw('amber');
        const restored = await measure();
        expectVisible(restored, 'amber', 'ltr');
        expectFade(restored, 'left');

        await scrollToStart(scroller());
        const manual = await measure();
        expect(manual.rect('scroll-viewport').scrollLeft).toBe(0);
        expect(manual.rect('tab-amber').receivesPointer).toBe(false);
        expectFade(manual, 'right');

        await draw('elm');
        expectVisible(await measure(), 'elm', 'ltr');
        await draw('cedar');
        expectVisible(await measure(), 'cedar', 'ltr');

        await scrollToStart(scroller());
        expect((await measure()).rect('tab-cedar').receivesPointer).toBe(false);
        await draw('cedar', [{ ...tabs[0]!, key: 'ash', title: 'ash.txt' }, ...tabs]);
        expectVisible(await measure(), 'cedar', 'ltr');

        await draw('elm', tabs.slice(0, 2));
        const fits = await measure();
        expectVisible(fits, 'elm', 'ltr');
        expectVisible(fits, 'blue', 'ltr');
        expect(fits.rects.has('edge-fade')).toBe(false);
    });
}, 90_000);

it('reveals the restored Details tab in RTL at 200% text', async () => {
    await withStrip('rtl', true, async ({ draw, measure }) => {
        await draw('amber');
        const layout = await measure();
        expect(layout.textRects('amber.txt')[0]?.fontSize).toBe(24);
        expectVisible(layout, 'amber', 'rtl');
        expectFade(layout, 'right');
    });
}, 90_000);

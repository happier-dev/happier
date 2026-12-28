// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { resolveTabBarMetrics } from '@/components/ui/navigation/tabBarMetrics';
import { InboxSummaryProvider } from '@/hooks/inbox/useInboxSummary';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { installWebLayoutBridge, measureWebLayout, type WebLayoutMeasurement, type WebLayoutRect } from '@/dev/testkit/render/measureWebLayout';
import { getStorage } from '@/sync/domains/state/storage';
import { CockpitTabBar, CockpitTabBarActionView, type CockpitTabBarTabDefinition } from './CockpitTabBar';
import { MainAppTabBar } from './MainAppTabBar';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-gesture-handler', async () => {
    const { ScrollView } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { ScrollView };
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installWebLayoutBridge();

const shots = process.env.HAPPIER_WEB_LAYOUT_SHOTS;
const GERMAN_MAIN = [
    ['sessions', 'Meine Arbeit', 'chats-circle'], ['projects', 'Projekte', 'folder'], ['inbox', 'Posteingang', 'tray'],
    ['workflows', 'Workflows', 'tree-structure'], ['settings', 'Einstellungen', 'gear'],
] as const;
const GERMAN_DETAIL = [
    ['chat', 'Unterhaltung', 'chats-circle'], ['files', 'Dateien', 'folder'], ['git', 'Änderungen', 'tree-structure'],
    ['terminal', 'Terminal', 'terminal'], ['browser', 'Vorschau', 'globe'],
] as const;
const tabsOf = (names: readonly (readonly [string, string, string])[]) => names.map(([id, label, icon]) =>
    ({ id, label, icon, accessibilityLabel: label })) as unknown as readonly CockpitTabBarTabDefinition<string>[];
const more = <CockpitTabBarActionView testID="more" label="Mehr" icon="dots-three" onPress={() => {}} metrics={resolveTabBarMetrics('regular', true)} />;
const plus = <View testID="plus" style={{ flex: 1 }} />;

// The bar decides what fits from the window's width: RNW reads it from the document, a boundary jsdom leaves at 0.
const clientWidth = Object.getOwnPropertyDescriptor(document.documentElement, 'clientWidth');
function setWindowWidth(width: number) {
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
    window.dispatchEvent(new Event('resize'));
}

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
    await act(async () => root?.unmount());
    host?.remove();
    root = host = null;
    if (clientWidth) Object.defineProperty(document.documentElement, 'clientWidth', clientWidth);
    else Reflect.deleteProperty(document.documentElement, 'clientWidth');
});

async function measureBar(bar: React.ReactElement, width: number, name: string, labels: readonly string[]) {
    setWindowWidth(width);
    getStorage().setState((state) => ({ settings: { ...state.settings, tabBarSize: 'regular', tabBarShowLabels: true } }));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(
        <InjectedAuthProvider credentials={null}><InboxSummaryProvider>
            <View style={{ width, height: 160, position: 'relative' }}>{bar}</View>
        </InboxSummaryProvider></InjectedAuthProvider>,
    ));
    return measureWebLayout(host, {
        viewport: { width, height: 160 }, texts: labels, settle: (replay) => act(replay),
        ...(shots ? { screenshotPath: `${shots}/${name}-${width}.png` } : {}),
    });
}

/** A label is one line: every fragment the browser drew for it shares one top. */
const lines = (rects: readonly WebLayoutRect[]) => new Set(rects.flatMap((rect) => rect.textFragments ?? []).map((line) => Math.round(line.top))).size;
const overlap = (a: WebLayoutRect, b: WebLayoutRect) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

/** Each name stands on one line and never runs into the next one. */
function expectNames(layout: WebLayoutMeasurement, labels: readonly string[]) {
    const names = labels.map((label) => layout.textRects(label));
    for (const [index, name] of names.entries()) expect(lines(name), labels[index]).toBe(1);
    for (const [index, name] of names.slice(1).entries()) expect(name[0]!.left, `${labels[index]} into ${labels[index + 1]}`).toBeGreaterThanOrEqual(names[index]![0]!.right);
}

// Phone walkthrough on the 12-28 App: with labels on, five German tabs ran into each other and the end of the bar;
// Settings lay 36 px under More, so a touch on Settings opened More.
it.each([430, 390, 360])('keeps every labelled phone tab off More and the "+", each name on one line (%i)', async (width) => {
    const labels = [...GERMAN_MAIN.map(([, label]) => label), 'Mehr'];
    const layout = await measureBar(
        <MainAppTabBar activeTab="sessions" selectedDestinationId="sessions" onTabPress={() => {}} trailingAccessory={plus} more={() => more}
            destinations={{ tabs: tabsOf(GERMAN_MAIN), mainTabKeys: [], onPress: () => {} }} />,
        width, 'main', labels);
    // More stands outside the bar's track: a tab scrolled past the track's end is not drawn, so it takes no touch there.
    const trackEnd = layout.rects.get('main-app-tabbar:track-end')?.[0]?.left ?? Infinity;
    const fixed = ['tabbar-tab-sessions', 'more', 'plus'].map((id) => [id, layout.rect(id)] as const);
    for (const [index, [id, rect]] of fixed.entries()) {
        for (const [otherId, other] of fixed.slice(index + 1)) expect(overlap(rect, other), `${id} over ${otherId}`).toBe(false);
        expect(rect.right, id).toBeLessThanOrEqual(width);
        expect(rect.left, id).toBeGreaterThanOrEqual(0);
    }
    expect(layout.rect('more').receivesPointer).toBe(true);
    // Tabs that do not fit ride the bar's track: neighbours never share ground.
    const tabs = GERMAN_MAIN.map(([id]) => layout.rect(`tabbar-tab-${id}`));
    for (const [index, tab] of tabs.slice(1).entries()) expect(overlap(tabs[index]!, tab), `tab ${index} over ${index + 1}`).toBe(false);
    for (const [index, tab] of tabs.entries()) if (tab.right <= trackEnd) expect(tab.receivesPointer, `tab ${index}`).toBe(true);
    if (trackEnd === Infinity) for (const tab of tabs) expect(overlap(tab, layout.rect('more'))).toBe(false);
    else expect(layout.rect('more').left).toBeGreaterThanOrEqual(trackEnd);
    expectNames(layout, GERMAN_MAIN.map(([, label]) => label));
    expect(lines(layout.textRects('Mehr'))).toBe(1);
});

it.each([390, 360])("keeps a detail page's labelled tabs off its More, each name on one line (%i)", async (width) => {
    const labels = [...GERMAN_DETAIL.map(([, label]) => label), 'Mehr'];
    const layout = await measureBar(
        <CockpitTabBar activeSurface="chat" barTestId="detail-bar" tabs={tabsOf(GERMAN_DETAIL)} tabTestIdPrefix="detail-tab-" layout="fit"
            opaqueBand={false} onSurfacePress={() => {}} metrics={resolveTabBarMetrics('regular', true)} trailing={more} />,
        width, 'detail', labels);
    const targets = [...GERMAN_DETAIL.map(([id]) => `detail-tab-${id}`), 'more'];
    const rects = targets.map((id) => layout.rect(id));
    for (const [index, rect] of rects.entries()) {
        expect(rect.receivesPointer, targets[index]).toBe(true);
        expect(rect.right, targets[index]).toBeLessThanOrEqual(width);
        for (const other of rects.slice(index + 1)) expect(overlap(rect, other), targets[index]).toBe(false);
    }
    expectNames(layout, labels);
});

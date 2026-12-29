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
import { useDetailPhoneBarPresentation, useDetailPhonePlacement } from './detailPhoneNavigation';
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
    document.getElementById('larger-text')?.remove();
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
    return measureHost(width, name, labels);
}

/** The same bar, still mounted, after the person went somewhere else. */
async function remeasureBar(bar: React.ReactElement, width: number, name: string, labels: readonly string[]) {
    await act(async () => root!.render(
        <InjectedAuthProvider credentials={null}><InboxSummaryProvider>
            <View style={{ width, height: 160, position: 'relative' }}>{bar}</View>
        </InboxSummaryProvider></InjectedAuthProvider>,
    ));
    return measureHost(width, name, labels);
}

async function measureHost(width: number, name: string, labels: readonly string[]) {
    return measureWebLayout(host!, {
        viewport: { width, height: 160 }, texts: labels, settle: (replay) => act(async () => {
            await replay();
            // A browser tells a scroller that it moved; jsdom only stores the offset, and the track's edge fade would stand at its start.
            for (const element of host!.querySelectorAll('*')) if (element.scrollLeft > 0) element.dispatchEvent(new Event('scroll'));
        }),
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

const ENGLISH_MAIN = [
    ['sessions', 'My work', 'chats-circle'], ['projects', 'Projects', 'folder'], ['inbox', 'Inbox', 'tray'],
    ['workflows', 'Workflows', 'tree-structure'], ['settings', 'Settings', 'gear'],
] as const;
const sessionTabs = (files: string, companion: string) => [
    ['chat', 'Custom ACP Agent', 'chats-circle'], ['files', files, 'folder'], ['git', 'Git', 'tree-structure'],
    ['companion', companion, 'stack'], ['terminal', 'Terminal', 'terminal'],
] as const;
type TabNames = readonly (readonly [id: string, label: string, icon: string])[];
const LANGUAGES: readonly (readonly [language: string, main: TabNames, session: TabNames, more: string])[] = [
    ['de', GERMAN_MAIN, sessionTabs('Dateien', 'Begleiter'), 'Mehr'],
    ['en', ENGLISH_MAIN, sessionTabs('Files', 'Companion'), 'More'],
];
/** On web the app's text size lives in its stylesheet (`useWebUiFontScale`), which this renderer has no classes for. */
function setTextScale(scale: number) {
    const sheet = document.createElement('style');
    sheet.id = 'larger-text';
    sheet.textContent = `[dir="auto"] { font-size: ${11 * scale}px !important; line-height: ${14 / 11} !important; }`;
    document.head.append(sheet);
}

/** What a person sees of the bar: the first tab beside the track, the track's own window, and More. */
function readBar(layout: WebLayoutMeasurement, barId: string, prefix: string, names: TabNames, active: string) {
    const track = layout.rect(`${barId}:track`);
    const tabs = names.map(([id, label]) => ({ id, label, rect: layout.rect(`${prefix}${id}`) }));
    const beside = tabs[0]!.rect.right <= track.left + 0.5;
    return { track, tabs, beside, slides: layout.rects.has(`${barId}:track-end`), open: tabs.find((tab) => tab.id === active)! };
}

/** The owner's rule of 12-29: every name whole, the open tab wholly in view, and a cut tab where more follows. */
function expectWholeNames(layout: WebLayoutMeasurement, barId: string, prefix: string, names: TabNames, active: string, moreName: string, width: number) {
    const more = layout.rect('more');
    for (const { label, rect } of [...names.map(([id, label]) => ({ label, rect: layout.rect(`${prefix}${id}`) })), { label: moreName, rect: more }]) {
        const name = layout.textRects(label)[0]!;
        expect(lines([name]), label).toBe(1);
        expect(name.scrollWidth!, `${label} is whole`).toBeLessThanOrEqual(name.clientWidth!);
        expect(name.left, `${label} starts in its tab`).toBeGreaterThanOrEqual(rect.left);
        expect(name.right, `${label} ends in its tab`).toBeLessThanOrEqual(rect.right + 0.5);
        expect(rect.width, `${label} takes a finger`).toBeGreaterThanOrEqual(44);
    }
    const { track, tabs, beside, slides, open } = readBar(layout, barId, prefix, names, active);
    // The first tab stands beside the track; what slid under it is not drawn there.
    const inTrack = tabs.slice(beside ? 1 : 0);
    for (const [index, tab] of inTrack.slice(1).entries()) expect(overlap(inTrack[index]!.rect, tab.rect), `tab ${index} over ${index + 1}`).toBe(false);
    expect(open.rect.receivesPointer).toBe(true);
    if (!(beside && open.id === tabs[0]!.id)) {
        expect(open.rect.left, `${open.label} is not cut at the start`).toBeGreaterThanOrEqual(track.left - 1);
        expect(open.rect.right, `${open.label} is not cut at the end`).toBeLessThanOrEqual(track.right + 1);
    }
    expect(more.left).toBeGreaterThanOrEqual(track.right - 0.5);
    expect(more.right).toBeLessThanOrEqual(width);
    expect(more.receivesPointer).toBe(true);
    const seen = (rect: WebLayoutRect) => Math.min(rect.right, track.right) - Math.max(rect.left, track.left);
    const cut = inTrack.filter(({ rect }) => rect.right > track.right + 4 || rect.left < track.left - 4);
    expect(slides).toBe(cut.length > 0);
    // Never a bar that looks finished while more follows: a tab is cut, showing and hiding enough to read as cut.
    if (slides) expect(cut.some(({ rect }) => seen(rect) >= 16 && rect.width - seen(rect) >= 16), 'a cut tab shows that more follows').toBe(true);
}

// Owner, 12-29 (proposal 1): names switched on are there to be read, so none ends in "…". What doesn't fit slides.
it.each([430, 390, 360].flatMap((width) => LANGUAGES.flatMap(([language, main, session, moreName]) =>
    [1, 1.7].flatMap((text) => ([['main', 'sessions'], ['main', 'inbox'], ['main', 'settings'], ['session', 'chat'], ['session', 'companion'], ['session', 'terminal']] as const)
        .map(([bar, active]) => ({ width, language, main, session, moreName, text, bar, active }))),
)))('keeps every name whole and the open tab in view ($bar, $active open, $language, $width px, text × $text)', async ({ width, language, main, session, moreName, text, bar, active }) => {
    const names = bar === 'main' ? main : session;
    const prefix = bar === 'main' ? 'tabbar-tab-' : 'detail-tab-';
    const moreTab = <CockpitTabBarActionView testID="more" label={moreName} icon="dots-three" onPress={() => {}} metrics={resolveTabBarMetrics('regular', true)} />;
    if (text !== 1) setTextScale(text);
    const layout = await measureBar(bar === 'main'
        ? <MainAppTabBar activeTab="sessions" selectedDestinationId={active} onTabPress={() => {}} trailingAccessory={plus} more={() => moreTab}
            destinations={{ tabs: tabsOf(names), mainTabKeys: [], onPress: () => {} }} />
        : <CockpitTabBar activeSurface={active} barTestId="detail-bar" tabs={tabsOf(names)} tabTestIdPrefix={prefix}
            opaqueBand={false} onSurfacePress={() => {}} metrics={resolveTabBarMetrics('regular', true)} trailing={moreTab} />,
    width, `${bar}-${active}-${language}-${text}`, [...names.map(([, label]) => label), moreName]);
    expectWholeNames(layout, bar === 'main' ? 'main-app-tabbar' : 'detail-bar', prefix, names, active, moreName, width);
});

it('brings a tab opened from More, by a link or by Back into view on a bar that already stands', async () => {
    const session = sessionTabs('Dateien', 'Begleiter');
    const visitor = [...session, ['browser', 'Vorschau', 'globe']] as const;
    const bar = (names: TabNames, active: string) => <CockpitTabBar activeSurface={active} barTestId="detail-bar" tabs={tabsOf(names)} tabTestIdPrefix="detail-tab-"
        opaqueBand={false} onSurfacePress={() => {}} metrics={resolveTabBarMetrics('regular', true)} trailing={more} />;
    const labels = [...visitor.map(([, label]) => label), 'Mehr'];
    for (const [names, active] of [[session, 'chat'], [visitor, 'browser'], [session, 'files'], [session, 'terminal'], [session, 'git'], [session, 'chat']] as const) {
        const layout = host === null
            ? await measureBar(bar(names, active), 360, `walk-${active}`, labels)
            : await remeasureBar(bar(names, active), 360, `walk-${active}`, labels);
        expectWholeNames(layout, 'detail-bar', 'detail-tab-', names, active, 'Mehr', 360);
    }
});

// "Always swipe between sessions" keeps the sideways axis for the swipe: there the names that don't fit wait in More.
it.each([390, 360])('holds in More what the whole names leave no room for, and never slides, when the swipe owns the axis (%i)', async (width) => {
    const names = sessionTabs('Dateien', 'Begleiter');
    const items = names.map(([id, title, icon]) => ({ id, title, icon: icon as 'folder', navigation: { kind: 'companion' as const }, phonePlacement: 'bar' as const }));
    let held: readonly string[] = [];
    const Bar = ({ active }: Readonly<{ active: string }>) => {
        const placement = useDetailPhonePlacement(items, 'sessionTabBar', 'session');
        const bar = useDetailPhoneBarPresentation({ items, placement, address: 'sessionTabBar', pageKind: 'session', activeId: active, select: () => {},
            overflowBehavior: 'more', native: false, onCustomize: () => {} });
        held = bar.held.map((item) => item.id);
        return <CockpitTabBar activeSurface={active} barTestId="detail-bar" tabs={tabsOf(names.filter(([id]) => bar.shown.some((item) => item.id === id)))}
            tabTestIdPrefix="detail-tab-" layout={bar.layout} onNamesMeasure={bar.onNamesMeasure} opaqueBand={false} onSurfacePress={() => {}} trailing={more} />;
    };
    const layout = await measureBar(<Bar active="chat" />, width, 'held', [...names.map(([, label]) => label), 'Mehr']);
    expect(held.length).toBeGreaterThan(0);
    const shown = names.filter(([id]) => !held.includes(id));
    expectWholeNames(layout, 'detail-bar', 'detail-tab-', shown, 'chat', 'Mehr', width);
    expect(layout.rects.has('detail-bar:track-end')).toBe(false);
});

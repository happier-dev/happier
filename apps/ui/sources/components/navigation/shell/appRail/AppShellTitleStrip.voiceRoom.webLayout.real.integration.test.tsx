// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import type { SplitCanvasHostControls } from '@/components/appShell/splitCanvas/components/SplitCanvasHost';
import { createWorkspaceBarGeometry, WorkspaceBarGeometryContext } from '@/components/appShell/workspace/titleBar/workspaceBarGeometry';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { createWorkspaceState, reduceWorkspaceState, type WorkspaceTab } from '@/components/appShell/workspace/workspaceState';
import { buildVoicePresenceFixture, type VoicePresenceFixtureState } from '@/components/dev/voicePresence/voicePresenceFixtures';
import { VoiceTopBarPresence } from '@/components/voice/presence/VoiceTopBarPresence';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';

import { AppShellTitleStrip } from './AppShellTitleStrip';
import { APP_SHELL_TITLE_STRIP_TRAILING_ROW } from './appRailMetrics';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedWebHostsMock } = await import('@/dev/testkit/mocks/reanimated');
    const react = await import('react');
    const { View } = await import('react-native');
    // The animation runtime on the web leaves a view with an exit where it last stood until its animation is over.
    class ExitingView extends react.Component<React.ComponentProps<typeof View> & { exiting?: unknown }> {
        private readonly host = react.createRef<HTMLElement>();
        override componentWillUnmount() {
            const element = this.host.current;
            if (!this.props.exiting || !element) return;
            const box = element.getBoundingClientRect();
            const ghost = element.cloneNode(true) as HTMLElement;
            ghost.dataset.testid = 'exiting';
            Object.assign(ghost.style, { position: 'fixed', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
            document.querySelector('[data-testid="app-shell-title-strip-trailing"]')!.appendChild(ghost);
        }
        override render() {
            const { exiting: _exiting, ...props } = this.props;
            return react.createElement(View as React.ElementType, { ...props, ref: this.host });
        }
    }
    const mock = await createReanimatedWebHostsMock();
    return { ...mock, default: { ...mock.default, View: ExitingView } };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/sync/sync', async () => ({ sync: (await import('@/dev/testkit/mocks/sync')).createSessionListHydrationSyncBoundary() }));
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => { const dom = await import('react-dom'); return { requireReactDOM: () => dom }; });
vi.mock('react-native-keyboard-controller', async () => ({ KeyboardAvoidingView: (await import('react-native')).View }));
installWebLayoutBridge();

const COLUMN_END = 320;
const STRIP_CONTROLS = ['workspace-new-tab-group_1', 'workspace-overflow-group_1', 'workspace-split-right'];

function workspace(split = false): WorkspaceNavigationContextValue {
    const tab = (id: string): WorkspaceTab => ({ id, target: { kind: `removed:${id}`, params: {} }, pinned: false, preview: false });
    let state = createWorkspaceState(tab('tab-0'));
    for (let index = 1; index < 9; index += 1) {
        state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: tab(`tab-${index}`), fallbackTitle: `Nightly release ${index}` });
    }
    if (split) state = reduceWorkspaceState(state, { type: 'splitTab', tabId: 'tab-8', sourceGroupId: 'group:1', targetGroupId: 'group:1', newGroupId: 'group:2',
        axis: 'row', placement: 'after', availableSizePx: 1120, minimumFirstSizePx: 100, minimumSecondSizePx: 100 });
    return {
        active: true, state, dispatch: () => {}, phone: null, canvasControlsRef: { current: null as SplitCanvasHostControls | null },
        closeTab: () => {}, closeTabs: () => {}, activateTab: () => {}, canGoBack: false, canGoForward: false, openHref: () => false,
        navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
        registerBackStep: () => () => {}, back: () => {}, forward: () => {},
    };
}

/** "Voice ended" stands for seconds and then leaves by itself; here it stands until the test says so. */
function voiceAt(state: VoicePresenceFixtureState) {
    const voice = buildVoicePresenceFixture(state);
    return voice.ended ? { ...voice, ended: { ...voice.ended, endedAt: Date.now() + 600_000 } } : voice;
}

// LIVE-20 row 4b: a call's bar grew at once, while the tabs waited for the browser to report its new size. For 0.1 to
// 0.2 s the bar lay over + New tab, All tabs and Split.
it.each([
    { width: 1440, reduced: false }, { width: 1440, reduced: true }, { width: 960, reduced: false },
])('the tabs give way in the same frame in which Voice grows, and back, in a $width px window (reduced motion: $reduced)', async ({ width, reduced }) => {
    setReducedMotionPreferenceOverride(reduced);
    const spies = [vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width),
        vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(700)];
    window.dispatchEvent(new Event('resize'));
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const geometry = createWorkspaceBarGeometry();
    geometry.setGroupFrame('group:1', { x: COLUMN_END, width: width - COLUMN_END });
    const value = workspace();
    const show = (state: VoicePresenceFixtureState) => act(async () => root.render(
        <WorkspaceNavigationProvider value={value}><WorkspaceBarGeometryContext.Provider value={geometry}>
            <AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} columnEndPx={COLUMN_END}
                workspaceCatalog={[]} trailing={<VoiceTopBarPresence voice={voiceAt(state)} />} />
        </WorkspaceBarGeometryContext.Provider></WorkspaceNavigationProvider>));
    const shots = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
    const measure = (name: string, settle: boolean) => measureWebLayout(host, { viewport: { width, height: 700 },
        ...(settle ? { settle: (replay: () => Promise<void>) => act(replay) } : {}),
        ...(shots ? { screenshotPath: `${shots}/voice-room-${width}-${reduced}-${name}.png` } : {}) });
    try {
        await show('rest');
        await measure('rest', true);
        for (const state of ['connecting', 'listening', 'ended', 'rest'] as const) {
            await show(state);
            // The frame the browser paints first: nothing has been measured and reported back yet.
            for (const settle of [false, true]) {
                const layout = await measure(`${state}-${settle ? 'later' : 'first'}`, settle);
                // What leaves with the bar may not stay behind on the tabs that take its place (LIVE-21).
                expect(layout.rects.get('exiting') ?? [], `words left behind beside ${state}`).toEqual([]);
                const voice = layout.rect('app-shell-title-strip-trailing');
                expect(voice.right).toBeLessThanOrEqual(width);
                for (const id of STRIP_CONTROLS) {
                    const control = layout.rect(id);
                    expect(control.right, `${id} beside ${state}`).toBeLessThanOrEqual(voice.left);
                    expect(control.receivesPointer, `${id} beside ${state}`).toBe(true);
                }
                // The row stands against Voice, as it does at rest.
                expect(Math.round(voice.left - layout.rect('workspace-split-right').right)).toBe(16);
            }
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
        spies.forEach(spy => spy.mockRestore());
        window.dispatchEvent(new Event('resize'));
        setReducedMotionPreferenceOverride(null);
    }
}, 120_000);

// LIVE-21b: while Voice was connecting, a narrowed right pane had neither its tab nor All tabs, and an empty tab while it listened.
it.each([{ pane: 300, launcher: true }, { pane: 288, launcher: false }])(
    'a $pane px right pane keeps its open tab, its close and All tabs through the whole call, beside Side Chat: $launcher', async ({ pane, launcher }) => {
        const width = 1100;
        const spies = [vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width),
            vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(700)];
        window.dispatchEvent(new Event('resize'));
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        const geometry = createWorkspaceBarGeometry();
        geometry.setGroupFrame('group:1', { x: COLUMN_END, width: width - COLUMN_END - pane });
        geometry.setGroupFrame('group:2', { x: width - pane, width: pane });
        const value = workspace(true);
        const shots = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
        const problems: string[] = [];
        try {
            for (const state of ['rest', 'connecting', 'listening', 'thinking', 'speaking', 'muted', 'reconnecting', 'start_failed', 'ended', 'rest'] as const) {
                await act(async () => root.render(
                    <WorkspaceNavigationProvider value={value}><WorkspaceBarGeometryContext.Provider value={geometry}>
                        <AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} columnEndPx={COLUMN_END} workspaceCatalog={[]}
                            trailing={<View style={APP_SHELL_TITLE_STRIP_TRAILING_ROW}>
                                {launcher ? <View style={{ width: 28, height: 28 }} /> : null}<VoiceTopBarPresence voice={voiceAt(state)} />
                            </View>} />
                    </WorkspaceBarGeometryContext.Provider></WorkspaceNavigationProvider>));
                const viewport = { width, height: 700 };
                await measureWebLayout(host, { viewport, settle: (replay) => act(replay) });
                const layout = await measureWebLayout(host, { viewport,
                    ...(shots ? { screenshotPath: `${shots}/pane-${pane}-${state}.png` } : {}) });
                const check = (label: string, holds: boolean | undefined, seen?: unknown) => { if (!holds) problems.push(`${state}: ${label} ${JSON.stringify(seen) ?? ''}`); };
                for (const id of ['workspace-tab-tab-8', 'workspace-tab-close-tab-8', 'workspace-overflow-group_2']) {
                    const rect = layout.rects.get(id)?.[0];
                    check(id, rect?.receivesPointer, rect);
                }
                const tab = layout.rects.get('document-tab-frame-tab-8')?.[0];
                check('a readable tab', tab && tab.right - tab.left >= 75, tab);
                const last = layout.rects.get(state === 'rest' ? 'voice-top-bar-rest' : state === 'ended' ? 'voice-top-bar-mark'
                    : state === 'start_failed' ? 'voice-top-bar-transport-dismiss' : 'voice-top-bar-transport-end')?.[0];
                check('Voice\'s last control in the window', last?.receivesPointer && last.right <= width, last);
            }
            expect(problems).toEqual([]);
        } finally {
            await act(async () => root.unmount());
            host.remove();
            spies.forEach(spy => spy.mockRestore());
            window.dispatchEvent(new Event('resize'));
        }
    }, 120_000);

// LIVE-21: a narrow pane came back from under the bar with + New tab, All tabs and Split alone, and only then with its tab.
// Only a pane too narrow for its open tab beside a call's controls still yields its whole row.
it('a pane that Voice covered gets its tab and its controls back together', async () => {
    const width = 1440;
    const spies = [vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width),
        vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(700)];
    window.dispatchEvent(new Event('resize'));
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const geometry = createWorkspaceBarGeometry();
    const rightPane = 250;
    geometry.setGroupFrame('group:1', { x: COLUMN_END, width: width - COLUMN_END - rightPane });
    geometry.setGroupFrame('group:2', { x: width - rightPane, width: rightPane });
    const value = workspace(true);
    const show = (state: VoicePresenceFixtureState) => act(async () => root.render(
        <WorkspaceNavigationProvider value={value}><WorkspaceBarGeometryContext.Provider value={geometry}>
            <AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} columnEndPx={COLUMN_END}
                workspaceCatalog={[]} trailing={<VoiceTopBarPresence voice={voiceAt(state)} />} />
        </WorkspaceBarGeometryContext.Provider></WorkspaceNavigationProvider>));
    const row = () => host.querySelector('[data-testid="workspace-tabs-group_2"]');
    const seen = async () => {
        const layout = await measureWebLayout(host, { viewport: { width, height: 700 } });
        const [tab, allTabs] = [layout.rect('workspace-tab-tab-8'), layout.rect('workspace-overflow-group_2')];
        return { tabPx: Math.round(Math.min(tab.right, layout.rects.get('document-tab-viewport')!.at(-1)!.right) - tab.left), allTabsPx: Math.round(allTabs.left),
            newTab: layout.rects.has('workspace-new-tab-group_2'), split: layout.rects.has('workspace-split-right') };
    };
    let first: Awaited<ReturnType<typeof seen>> | undefined;
    try {
        await show('connecting');
        await measureWebLayout(host, { viewport: { width, height: 700 }, settle: (replay) => act(replay) });
        expect(row()).toBeNull();
        await show('rest');
        await measureWebLayout(host, { viewport: { width, height: 700 }, settle: async (replay) => {
            await act(replay);
            if (row()) first ??= await seen();
        } });
        const settled = await seen();
        expect(settled.tabPx).toBeGreaterThan(30);
        expect(first).toEqual(settled);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        spies.forEach(spy => spy.mockRestore());
        window.dispatchEvent(new Event('resize'));
    }
}, 120_000);

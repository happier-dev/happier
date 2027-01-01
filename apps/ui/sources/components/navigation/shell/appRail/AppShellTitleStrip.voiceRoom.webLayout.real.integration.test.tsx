// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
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

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/sync/sync', async () => ({ sync: (await import('@/dev/testkit/mocks/sync')).createSessionListHydrationSyncBoundary() }));
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => { const dom = await import('react-dom'); return { requireReactDOM: () => dom }; });
vi.mock('react-native-keyboard-controller', async () => ({ KeyboardAvoidingView: (await import('react-native')).View }));
installWebLayoutBridge();

const COLUMN_END = 320;
const STRIP_CONTROLS = ['workspace-new-tab-group_1', 'workspace-overflow-group_1', 'workspace-split-right'];

function workspace(): WorkspaceNavigationContextValue {
    const tab = (id: string): WorkspaceTab => ({ id, target: { kind: `removed:${id}`, params: {} }, pinned: false, preview: false });
    let state = createWorkspaceState(tab('tab-0'));
    for (let index = 1; index < 9; index += 1) {
        state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: tab(`tab-${index}`), fallbackTitle: `Nightly release ${index}` });
    }
    return {
        active: true, state, dispatch: () => {}, phone: null, canvasControlsRef: { current: null as SplitCanvasHostControls | null },
        closeTab: () => {}, closeTabs: () => {}, activateTab: () => {}, canGoBack: false, canGoForward: false, openHref: () => false,
        navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
        registerBackStep: () => () => {}, back: () => {}, forward: () => {},
    };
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
                workspaceCatalog={[]} trailing={<VoiceTopBarPresence voice={buildVoicePresenceFixture(state)} />} />
        </WorkspaceBarGeometryContext.Provider></WorkspaceNavigationProvider>));
    const shots = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
    const measure = (name: string, settle: boolean) => measureWebLayout(host, { viewport: { width, height: 700 },
        ...(settle ? { settle: (replay: () => Promise<void>) => act(replay) } : {}),
        ...(shots ? { screenshotPath: `${shots}/voice-room-${width}-${reduced}-${name}.png` } : {}) });
    try {
        await show('rest');
        await measure('rest', true);
        for (const state of ['connecting', 'listening', 'rest'] as const) {
            await show(state);
            // The frame the browser paints first: nothing has been measured and reported back yet.
            for (const settle of [false, true]) {
                const layout = await measure(`${state}-${settle ? 'later' : 'first'}`, settle);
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

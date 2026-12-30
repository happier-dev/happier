// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import type { SplitCanvasHostControls } from '@/components/appShell/splitCanvas/components/SplitCanvasHost';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { preloadTranslations, setPreferredLanguageFromSettings } from '@/text';
import type { WorkspaceNavigationContextValue } from '../WorkspaceNavigationContext';
import { registerMountedWorkspaceAction } from '../workspaceActionRuntime';
import { createWorkspaceState, reduceWorkspaceState, type WorkspaceTab } from '../workspaceState';
import { WorkspaceGroupTabs } from './WorkspaceGroupTabs';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/sync/sync', async () => ({ sync: (await import('@/dev/testkit/mocks/sync')).createSessionListHydrationSyncBoundary() }));
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => { const dom = await import('react-dom'); return { requireReactDOM: () => dom }; });
vi.mock('react-native-keyboard-controller', async () => ({ KeyboardAvoidingView: (await import('react-native')).View }));
installWebLayoutBridge();

const shots = process.env.HAPPIER_TEST_WEB_LAYOUT_SHOTS;
const OPEN = 'Versionsverwaltung';
const WINDOW = { width: 834, height: 700 };

function paneState(pinned: number) {
    const tab = (id: string, isPinned = false): WorkspaceTab => ({ id, target: { kind: `removed:${id}`, params: {} }, pinned: isPinned, preview: false });
    let state = createWorkspaceState(tab('first', pinned > 0));
    for (let index = 1; index < pinned; index += 1) state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: tab(`pin-${index}`, true), fallbackTitle: `Pin ${index}` });
    state = reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: tab('other'), fallbackTitle: 'Store' });
    return reduceWorkspaceState(state, { type: 'openTab', groupId: 'group:1', tab: tab('open'), fallbackTitle: OPEN });
}

// Two panes beside the side list on an 834 px tablet: the title strip's own controls left the right pane 111 px, and
// its + New tab, All tabs and split took all of it. No tab showed at all.
it.each([
    { width: 111, split: true, placement: 'bar', pinned: 0, folded: true },
    { width: 150, split: true, placement: 'bar', pinned: 0, folded: true },
    { width: 193, split: false, placement: 'strip', pinned: 0, folded: false },
    { width: 300, split: true, placement: 'bar', pinned: 3, folded: false },
    { width: 700, split: true, placement: 'bar', pinned: 1, folded: false },
] as const)('shows the open tab with its name and close in a $width px $placement ($pinned pinned)', async ({ width, split, placement, pinned, folded }) => {
    await preloadTranslations('de');
    await setPreferredLanguageFromSettings('de');
    const requests: string[] = [];
    const unregister = registerMountedWorkspaceAction(async request => { requests.push(request.actionId); return { ok: true, result: {} } as never; });
    const state = paneState(pinned);
    const workspace: WorkspaceNavigationContextValue = {
        active: true, state, dispatch: () => {}, phone: null, canvasControlsRef: { current: null as SplitCanvasHostControls | null },
        closeTab: () => {}, closeTabs: () => {}, activateTab: () => {}, canGoBack: false, canGoForward: false, openHref: () => false,
        navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
        registerBackStep: () => () => {}, back: () => {}, forward: () => {},
    };
    const trailing = split ? <View testID="split" style={{ width: 28, height: 28 }} /> : undefined;
    // RNW's window reads the document's box, which jsdom reports as 0 (a phone) at every width.
    const spies = [vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(WINDOW.width),
        vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(WINDOW.height)];
    window.dispatchEvent(new Event('resize'));
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const measure = (name: string) => measureWebLayout(document.body, { viewport: WINDOW, texts: [OPEN], settle: replay => act(replay),
        ...(shots ? { screenshotPath: `${shots}/tabs-${name}-${placement}-${width}-${pinned}.png` } : {}) });
    try {
        await act(async () => root.render(<View testID="pane" style={{ width, height: 40, flexDirection: 'row', alignItems: 'center' }}>
            <WorkspaceGroupTabs workspace={workspace} group={state.groups['group:1']!} catalog={[]} focused placement={placement} trailing={trailing} />
        </View>));
        const layout = await measure('closed');
        const pane = layout.rect('pane');
        const close = layout.rect('workspace-tab-close-open');
        expect(close.receivesPointer).toBe(true);
        expect(close.right).toBeLessThanOrEqual(pane.right);
        const name = layout.textRects(OPEN)[0]!;
        expect(name.receivesPointer).toBe(true);
        expect(name.width).toBeGreaterThanOrEqual(39);
        expect(name.left).toBeGreaterThanOrEqual(pane.left);
        expect(name.right).toBeLessThanOrEqual(close.left);
        const allTabs = layout.rect('workspace-overflow-group_1');
        expect(allTabs.receivesPointer).toBe(true);
        expect(close.right).toBeLessThanOrEqual(allTabs.left);
        expect(allTabs.right).toBeLessThanOrEqual(pane.right);
        if (width === 700) {
            // With room, every tab, pinned mark and control stands in the strip as before.
            for (const id of ['workspace-tab-first', 'workspace-tab-other', 'split']) expect(layout.rect(id).receivesPointer, id).toBe(true);
        }
        if (!folded) {
            expect(layout.rect('workspace-new-tab-group_1').receivesPointer).toBe(true);
            return;
        }
        // What gave way for the tab is one press away, in the list that already names every tab.
        await act(async () => byId('workspace-overflow-group_1')!.click());
        // The list mounts its rows once it has a height.
        await vi.waitFor(async () => {
            await measure('menu');
            expect(byId('workspace-overflow-tab-other')).not.toBeNull();
        }, { timeout: 60_000 });
        await act(async () => byId('workspace-overflow-new-tab')!.click());
        await vi.waitFor(() => expect(requests).toEqual(['workspace.tabs.open']));
    } finally {
        await act(async () => root.unmount());
        unregister();
        host.remove();
        spies.forEach(spy => spy.mockRestore());
        window.dispatchEvent(new Event('resize'));
        await setPreferredLanguageFromSettings('en');
    }
}, 120_000);

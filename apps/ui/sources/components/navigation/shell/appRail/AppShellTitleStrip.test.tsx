import { createStore } from 'zustand/vanilla';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { readHitFrameReach } from '@/dev/testkit/harness/hitFrameReach';
import { trackBrowserHistoryNavigation } from '@/utils/navigation/browserHistoryNavigation';
import { clearActiveUnsavedChangesGuard, setActiveUnsavedChangesGuard } from '@/utils/navigation/runGuardedNavigation';
import { HappierUiPlatformProvider } from '@happier-dev/plugin-ui/environment';

import { installNavigationShellCommonModuleMocks } from '../navigationShellTestHelpers';

const router = vi.hoisted(() => ({ navigate: vi.fn(), push: vi.fn(), replace: vi.fn(), back: vi.fn() }));

installNavigationShellCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ pathname: () => '/settings/appearance', router }).module;
    },
});

vi.mock('@/components/inbox/actionOperations/ActionOperationActivityButton', () => ({
    ActionOperationActivityButton: () => null,
}));

afterEach(() => {
    standardCleanup();
    router.navigate.mockReset();
    router.push.mockReset();
});

// Load the composed shell before per-test deadlines; its first import compiles the route graph.
const { AppShellTitleStrip } = await import('./AppShellTitleStrip');
const { buildKeyboardShortcutLabels } = await import('@/keyboard/runtime');
const { KeyboardShortcutLabelsContext } = await import('@/keyboard/shortcutLabels');

describe('AppShellTitleStrip', () => {
    it('shows the effective history shortcuts in the real button tooltips', async () => {
        const { act } = await import('react-test-renderer');
        const labels = buildKeyboardShortcutLabels('windows', 'web', { webHost: 'browser' });
        const navigation = { canGoBack: true, canGoForward: true, back: vi.fn(), forward: vi.fn(), openHref: vi.fn() };
        const screen = await renderScreen(
            <KeyboardShortcutLabelsContext.Provider value={createStore(() => (labels))}>
                <AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} navigation={navigation} />
            </KeyboardShortcutLabelsContext.Provider>,
        );
        for (const direction of ['back', 'forward'] as const) {
            const id = `app-shell-${direction}`;
            await act(async () => { screen.findByTestId(id)?.props.onHoverIn?.(); });
            // The real IconButton resolves the text before the portaled tooltip is placed.
            expect(screen.findByTestId(`${id}-tooltip`)?.props.label).toContain(labels[`workspace.history.${direction}`]);
            await act(async () => { screen.findByTestId(id)?.props.onHoverOut?.(); });
        }
    });
    it('keeps unavailable history buttons disabled and hides their held hints', async () => {
        const { KeyboardShortcutHintsShownContext } = await import('@/keyboard/shortcutLabels');
        const source = { subscribe: () => () => {}, getState: () => true };
        const navigation = { canGoBack: true, canGoForward: false, back: vi.fn(), forward: vi.fn(), openHref: vi.fn() };
        const labels = { ...buildKeyboardShortcutLabels('windows', 'web', { webHost: 'browser' }), 'workspace.history.forward': undefined };
        const screen = await renderScreen(<KeyboardShortcutLabelsContext.Provider value={createStore(() => (labels))}>
            <KeyboardShortcutHintsShownContext.Provider value={source}>
                <AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} navigation={navigation} />
            </KeyboardShortcutHintsShownContext.Provider>
        </KeyboardShortcutLabelsContext.Provider>);
        expect(screen.findByTestId('app-shell-back')?.props.disabled).toBe(false);
        expect(screen.findByTestId('app-shell-forward')?.props.disabled).toBe(true);
        expect(screen.tree.findAllHostsByTestId('app-shell-back-key-hint').length).toBeGreaterThan(0);
        expect(screen.tree.findAllHostsByTestId('app-shell-forward-key-hint')).toHaveLength(0);
    });
    // The 24 px controls sit 8 px apart: a finger's hit area takes half of that on each side, so Back, Next and
    // the column toggle meet without overlapping.
    it('splits the gap between its controls instead of reaching 10 px into the next one', async () => {
        const { AppShellTitleStrip } = await import('./AppShellTitleStrip');
        const screen = await renderScreen(
            <HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
                <AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} />
            </HappierUiPlatformProvider>,
        );
        for (const id of ['app-shell-back', 'app-shell-forward', 'app-shell-column-toggle']) {
            const reach = readHitFrameReach(screen.findByTestId(id)!);
            expect([reach?.left, reach?.right]).toEqual([4, 4]);
        }
    });
    it('uses workspace availability and actions for the shell history controls', async () => {
        const navigation = { canGoBack: true, canGoForward: true, back: vi.fn(), forward: vi.fn(), openHref: vi.fn() };
        const { AppShellTitleStrip } = await import('./AppShellTitleStrip');
        const screen = await renderScreen(
            <AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} navigation={navigation} />,
        );
        const back = screen.findByTestId('app-shell-back');
        const forward = screen.findByTestId('app-shell-forward');
        if (!back || !forward) throw new Error('Expected both shell history controls');
        expect(back.props.disabled).toBe(false);
        expect(forward.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('app-shell-back');
        await screen.pressByTestIdAsync('app-shell-forward');
        await screen.pressByTestIdAsync('app-shell-logo');
        expect(navigation.back).toHaveBeenCalledOnce();
        expect(navigation.forward).toHaveBeenCalledOnce();
        expect(navigation.openHref).toHaveBeenCalledWith('/');
        expect(router.push).not.toHaveBeenCalled();
    });
    it('follows browser Forward after discarding a draft with its own Back action', async () => {
        const history = {
            state: null as unknown,
            replaceState(state: unknown) { this.state = state; },
            pushState: (_state: unknown) => {},
            forward: vi.fn(),
        };
        const stopTracking = trackBrowserHistoryNavigation(history, () => {});
        // The tracked push updates the first entry before adding a Forward destination.
        history.pushState({});
        stopTracking();
        vi.stubGlobal('history', history);
        const onHistoryLeave = vi.fn();
        setActiveUnsavedChangesGuard({
            isDirtyRef: { current: true },
            requestDecision: async () => 'discard',
            onHistoryLeave,
            tag: 'title-strip-editor-test',
        });
        try {
            const screen = await renderScreen(
                <AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} />,
            );
            expect(screen.findByTestId('app-shell-forward')?.props.disabled).toBe(false);
            await screen.pressByTestIdAsync('app-shell-forward');
            expect(history.forward).toHaveBeenCalledOnce();
            expect(onHistoryLeave).not.toHaveBeenCalled();
        } finally {
            clearActiveUnsavedChangesGuard();
            vi.unstubAllGlobals();
        }
    });
    it('leads with the Happier logo, which opens the home screen, then the column toggle, back and forward', async () => {
        const { AppShellTitleStrip } = await import('./AppShellTitleStrip');
        const screen = await renderScreen(
            <AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} />,
        );
        const order = ['app-shell-logo', 'app-shell-column-toggle', 'app-shell-back', 'app-shell-forward'];
        const rendered = screen.root
            .findAll((node) => typeof node.props?.testID === 'string' && order.includes(node.props.testID))
            .map((node) => node.props.testID as string)
            .filter((id, index, all) => all.indexOf(id) === index);
        expect(rendered).toEqual(order);
        // Theme lives at the column's foot now, not in the strip.
        expect(screen.findAllByTestId('app-shell-theme-toggle')).toHaveLength(0);

        await screen.pressByTestIdAsync('app-shell-logo');
        const opened = [...router.navigate.mock.calls, ...router.push.mock.calls].map((call) => call[0]);
        expect(opened).toEqual(['/']);
    });
    it('keeps the workspace tabs clear of the trailing accessories when the window widens without resizing them', async () => {
        const { View } = await import('react-native');
        const { act } = await import('react-test-renderer');
        const { AppShellTitleStrip } = await import('./AppShellTitleStrip');
        const { WorkspaceTitleBar } = await import('@/components/appShell/workspace/titleBar/WorkspaceTitleBar');
        const screen = await renderScreen(
            <AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} workspaceCatalog={[]} trailing={<View />} />,
        );
        const layout = (testID: string, x: number, width: number) => screen.findByTestId(testID)?.props.onLayout?.({ nativeEvent: { layout: { x, y: 0, width, height: 40 } } });
        await act(async () => {
            layout('app-shell-title-strip', 0, 1400);
            layout('app-shell-title-strip-trailing', 1328, 60);
        });
        expect(screen.root.findByType(WorkspaceTitleBar).props.trailingStartPx).toBe(1400 - 10 - 60 - 12);
        // The strip ends 10 px after its last control, so a 28 px control centres on the right rail's axis (24 from the edge).
        // Widening moves the accessories without resizing them: only the strip reports a new size.
        await act(async () => { layout('app-shell-title-strip', 0, 1920); });
        expect(screen.root.findByType(WorkspaceTitleBar).props.trailingStartPx).toBe(1920 - 10 - 60 - 12);
    });
    it('moves the workspace tabs when a control appears before Back and Forward', async () => {
        const { act } = await import('react-test-renderer');
        const { WorkspaceTitleBar } = await import('@/components/appShell/workspace/titleBar/WorkspaceTitleBar');
        const strip = (columnEndPx: number | null) => <AppShellTitleStrip columnVisible={columnEndPx !== null} columnToggleAvailable
            onToggleColumn={() => {}} columnEndPx={columnEndPx} workspaceCatalog={[]} />;
        const screen = await renderScreen(strip(null));
        const controlsEnd = () => screen.root.findByType(WorkspaceTitleBar).props.clusterEndPx;
        const layout = (width: number) => screen.findByTestId('app-shell-title-strip-leading')?.props.onLayout?.({
            nativeEvent: { layout: { x: 0, y: 0, width, height: 40 } } });
        await act(async () => { layout(142); });
        expect(controlsEnd()).toBe(142);
        // Only the row around the arrows gets wider; the arrows keep their size, so the web reports nothing for them.
        await act(async () => { layout(174); });
        expect(controlsEnd()).toBe(174);
        // Over an open column the arrows stand against its end.
        await screen.update(strip(320));
        expect(controlsEnd()).toBe(320 - 16);
    });
});

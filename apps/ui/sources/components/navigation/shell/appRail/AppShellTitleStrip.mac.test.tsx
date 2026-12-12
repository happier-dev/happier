import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { installNavigationShellCommonModuleMocks } from '../navigationShellTestHelpers';

const desktopHostState = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(), platform: vi.fn() }));

installNavigationShellCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ pathname: () => '/settings/appearance' }).module;
    },
});

vi.mock('@/components/inbox/actionOperations/ActionOperationActivityButton', () => ({
    ActionOperationActivityButton: () => null,
}));

// Tauri invocation and events are the platform boundary; the real chrome bridge and strip stay under test.
vi.mock('@/utils/platform/desktopHost', () => ({
    isDesktopHost: () => true,
    invokeDesktopHost: (command: string, args?: Record<string, unknown>) => desktopHostState.invoke(command, args),
    desktopHostKind: () => 'tauri',
    desktopHostPlatform: desktopHostState.platform,
    listenDesktopHostEvent: (event: string, handler: (payload: unknown) => void) => desktopHostState.listen(event, handler),
}));

const { AppShellTitleStrip } = await import('./AppShellTitleStrip');

const policy = (strategy: string) => async (command: string) => command === 'desktop_get_window_chrome_policy'
    ? { strategy }
    : { isMaximized: false, isFullscreen: false };

describe('AppShellTitleStrip window chrome', () => {
    beforeEach(() => {
        desktopHostState.invoke.mockReset();
        desktopHostState.platform.mockReturnValue('linux');
        desktopHostState.listen.mockReset();
        desktopHostState.listen.mockResolvedValue(async () => {});
    });
    afterEach(() => standardCleanup());

    it('draws no logo where macOS draws the window buttons', async () => {
        desktopHostState.invoke.mockImplementation(policy('native-macos-traffic-lights'));
        const screen = await renderScreen(<AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(screen.findAllByTestId('app-shell-logo')).toHaveLength(0);
        expect(screen.findByTestId('app-shell-column-toggle')).toBeTruthy();
    });
    it('keeps the logo on a desktop that draws its own window controls', async () => {
        desktopHostState.invoke.mockImplementation(policy('custom-controls'));
        const screen = await renderScreen(<AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(screen.findAllByTestId('app-shell-logo').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('app-shell-title-strip-trailing')).toHaveLength(0);
        expect(screen.findByTestId('desktop-window-controls-host')).toBeTruthy();
    });

    it('reserves the trailing workspace span for one Windows controls host alongside Voice', async () => {
        const { View } = await import('react-native');
        const { WorkspaceTitleBar } = await import('@/components/appShell/workspace/titleBar/WorkspaceTitleBar');
        desktopHostState.platform.mockReturnValue('windows');
        desktopHostState.invoke.mockImplementation(policy('custom-controls'));
        const screen = await renderScreen(<AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}}
            workspaceCatalog={[]} trailing={<View testID="voice-accessory" />} />);
        await act(async () => { await Promise.resolve(); });
        const trailing = screen.findByTestId('app-shell-title-strip-trailing');
        expect(trailing?.findAll((node) => node.props.testID === 'desktop-window-controls-host').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('desktop-window-controls-host')).toHaveLength(1);
        const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: 40 } } });
        await act(async () => {
            screen.findByTestId('app-shell-title-strip')?.props.onLayout(layout(800));
            trailing?.props.onLayout(layout(148));
        });
        expect(screen.root.findByType(WorkspaceTitleBar).props.trailingStartPx).toBe(630);
    });
});

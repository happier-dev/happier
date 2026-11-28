/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { KeyboardShortcutProvider, useKeyboardCommand } from '@/keyboard/KeyboardShortcutProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { selectBrowserToolbarModel } from '@/sync/domains/browser/shell';
import { useBrowserKeyboardShortcuts } from './useBrowserKeyboardShortcuts';
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
afterEach(standardCleanup);
it('releases browser history commands when another surface owns focus', async () => {
    const back = vi.fn();
    const forward = vi.fn();
    let invoke: ReturnType<typeof useKeyboardCommand> = () => false;
    function Browser() {
        invoke = useKeyboardCommand();
        useBrowserKeyboardShortcuts({ model: { ...selectBrowserToolbarModel(null), canGoBack: true, canGoForward: true },
            containsTarget: () => true, onBack: back, onForward: forward, onFocusAddress: () => {}, onReload: () => {}, onStop: () => {} });
        return null;
    }
    const element = (active: boolean) => <KeyboardShortcutProvider handlers={{}}><PluginSurfaceFocusEligibilityProvider active={active}><Browser /></PluginSurfaceFocusEligibilityProvider></KeyboardShortcutProvider>;
    const screen = await renderScreen(element(true));
    await act(async () => { expect(invoke('browser.back')).toBe(true); expect(invoke('browser.forward')).toBe(true); });
    await screen.update(element(false));
    await act(async () => { expect(invoke('browser.back')).toBe(false); expect(invoke('browser.forward')).toBe(false); });
    expect(back).toHaveBeenCalledOnce();
    expect(forward).toHaveBeenCalledOnce();
    await screen.unmount();
});

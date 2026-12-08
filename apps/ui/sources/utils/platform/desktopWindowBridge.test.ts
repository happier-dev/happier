import { afterEach, describe, expect, it, vi } from 'vitest';

const tauriState = vi.hoisted(() => ({
    isDesktop: false,
    invoke: vi.fn(),
    listen: vi.fn(),
}));

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => tauriState.isDesktop,
    invokeTauri: (command: string, args?: Record<string, unknown>) => tauriState.invoke(command, args),
    listenTauriEvent: (eventName: string, handler: (payload: unknown) => void) => tauriState.listen(eventName, handler),
}));

describe('desktopWindowBridge', () => {
    afterEach(() => {
        tauriState.isDesktop = false;
        tauriState.invoke.mockReset();
        tauriState.listen.mockReset();
        vi.restoreAllMocks();
    });

    it('disables window chrome safely outside Tauri', async () => {
        const bridge = await import('./desktopWindowBridge');
        const states: unknown[] = [];

        await bridge.minimizeDesktopWindow();
        await bridge.toggleDesktopWindowMaximize();
        await bridge.closeDesktopWindow();
        await bridge.startDesktopWindowDragging();
        const cleanup = await bridge.listenDesktopWindowState((state) => states.push(state));

        expect(await bridge.getDesktopWindowChromePolicy()).toEqual({ strategy: 'none' });
        expect(await bridge.getDesktopWindowState()).toEqual({ isMaximized: false });
        expect(states).toEqual([{ isMaximized: false }]);
        await expect(cleanup()).resolves.toBeUndefined();
        expect(tauriState.invoke).not.toHaveBeenCalled();
        expect(tauriState.listen).not.toHaveBeenCalled();
    });

    it('uses the disabled policy and default state for an unsupported native strategy', async () => {
        tauriState.isDesktop = true;
        tauriState.invoke.mockImplementation(async (command: string) => {
            if (command === 'desktop_get_window_chrome_policy') {
                return { strategy: 'unsupported' };
            }
            throw new Error(`Unexpected command: ${command}`);
        });

        const bridge = await import('./desktopWindowBridge');

        expect(await bridge.getDesktopWindowChromePolicy()).toEqual({ strategy: 'none' });
        expect(await bridge.getDesktopWindowState()).toEqual({ isMaximized: false });
    });

    it('recognizes the native Windows frame without disabling window actions', async () => {
        tauriState.isDesktop = true;
        tauriState.invoke.mockImplementation(async (command: string) => {
            if (command === 'desktop_get_window_chrome_policy') {
                return { strategy: 'native-windows-frame', canSetNativeTitleBar: true };
            }
            return true;
        });
        const bridge = await import('./desktopWindowBridge');

        expect(await bridge.getDesktopWindowChromePolicy()).toEqual({
            strategy: 'native-windows-frame', canSetNativeTitleBar: true,
        });
        await bridge.closeDesktopWindow();
        expect(tauriState.invoke.mock.calls.map(([command]) => command)).toContain('desktop_close_window');
    });

    it('lets the native host minimize the window when the chrome policy read fails', async () => {
        tauriState.isDesktop = true;
        let minimized = false;
        tauriState.invoke.mockImplementation(async (command: string) => {
            if (command === 'desktop_get_window_chrome_policy') throw new Error('policy unavailable');
            if (command !== 'desktop_minimize_window') throw new Error(`Unexpected command: ${command}`);
            minimized = true;
            return true;
        });

        const { minimizeDesktopWindow } = await import('./desktopWindowBridge');
        await minimizeDesktopWindow();

        expect(minimized).toBe(true);
    });

    it('reports rejected policy reads and window actions without breaking the renderer', async () => {
        tauriState.isDesktop = true;
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const policyError = new Error('window policy unavailable');
        const actionError = new Error('native window operation failed');
        tauriState.invoke.mockImplementation(async (command: string) => {
            throw command === 'desktop_get_window_chrome_policy' ? policyError : actionError;
        });

        const { closeDesktopWindow, getDesktopWindowChromePolicy } = await import('./desktopWindowBridge');
        await expect(getDesktopWindowChromePolicy()).resolves.toEqual({ strategy: 'none', readFailed: true });
        await expect(closeDesktopWindow()).resolves.toBeUndefined();

        expect(warn).toHaveBeenCalledWith(expect.any(String), 'desktop_get_window_chrome_policy', policyError);
        expect(warn).toHaveBeenCalledWith(expect.any(String), 'desktop_close_window', actionError);
    });

    it('publishes the recovered policy to existing observers after an invalid native response', async () => {
        tauriState.isDesktop = true;
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const recoveredPolicy = { strategy: 'custom-controls', canSetNativeTitleBar: true };
        tauriState.invoke.mockResolvedValueOnce(null).mockResolvedValueOnce(recoveredPolicy);
        const bridge = await import('./desktopWindowBridge');
        const controls = vi.fn();
        const settings = vi.fn();
        const stopControls = bridge.subscribeDesktopWindowChromePolicy(controls);
        const stopSettings = bridge.subscribeDesktopWindowChromePolicy(settings);

        try {
            await expect(bridge.getDesktopWindowChromePolicy()).resolves.toEqual({ strategy: 'none', readFailed: true });
            await expect(bridge.getDesktopWindowChromePolicy()).resolves.toEqual(recoveredPolicy);
            expect(bridge.getDesktopWindowChromePolicySnapshot()).toEqual(recoveredPolicy);
            expect(controls).toHaveBeenLastCalledWith(recoveredPolicy);
            expect(settings).toHaveBeenLastCalledWith(recoveredPolicy);
        } finally {
            stopControls();
            stopSettings();
        }
    });

    it('delivers window actions and reads the native presentation state', async () => {
        tauriState.isDesktop = true;
        tauriState.invoke.mockImplementation(async (command: string) => {
            if (command === 'desktop_get_window_chrome_policy') {
                return { strategy: 'custom-controls' };
            }
            if (command === 'desktop_get_window_state') {
                return { isMaximized: true };
            }
            return true;
        });

        const bridge = await import('./desktopWindowBridge');

        expect(await bridge.getDesktopWindowState()).toEqual({ isMaximized: true });
        await bridge.minimizeDesktopWindow();
        await bridge.toggleDesktopWindowMaximize();
        await bridge.closeDesktopWindow();
        await bridge.startDesktopWindowDragging();

        expect(tauriState.invoke.mock.calls.map(([command]) => command)).toEqual([
            'desktop_get_window_chrome_policy',
            'desktop_get_window_state',
            'desktop_minimize_window',
            'desktop_toggle_window_maximize',
            'desktop_close_window',
            'desktop_start_window_dragging',
        ]);
    });

    it('emits normalized initial and live window state with resilient cleanup', async () => {
        tauriState.isDesktop = true;
        let liveHandler: ((payload: unknown) => void) | undefined;
        const unlisten = vi.fn(() => {
            throw new Error('window already closed');
        });

        tauriState.invoke.mockImplementation(async (command: string) => {
            if (command === 'desktop_get_window_chrome_policy') {
                return { strategy: 'custom-controls' };
            }
            if (command === 'desktop_get_window_state') {
                return { isMaximized: true };
            }
            return true;
        });
        tauriState.listen.mockImplementation(async (_eventName: string, handler: (payload: unknown) => void) => {
            liveHandler = handler;
            return unlisten;
        });

        const bridge = await import('./desktopWindowBridge');
        const states: unknown[] = [];
        const cleanup = await bridge.listenDesktopWindowState((state) => states.push(state));
        liveHandler?.({ isMaximized: 'not-a-boolean' });
        liveHandler?.({ isMaximized: true });

        expect(states).toEqual([
            { isMaximized: true },
            { isMaximized: false },
            { isMaximized: true },
        ]);
        expect(tauriState.listen).toHaveBeenCalledWith('desktopWindow://state', expect.any(Function));
        await expect(cleanup()).resolves.toBeUndefined();
    });
});

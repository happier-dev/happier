import { afterEach, expect, it, vi } from 'vitest';

import { installOptionalNativeModuleForTests } from '@/dev/expoModulesCoreStub';
import { createReactNativeAppStateEmitter } from '@/dev/testkit/mocks/reactNative';

afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock('react-native');
    vi.resetModules();
});

it('wakes an offline Home on a foreground native path change, inside the server retry delay', async () => {
    const appState = createReactNativeAppStateEmitter('active');
    vi.doMock('react-native', async () => (
        await import('@/dev/testkit/mocks/reactNative')
    ).createReactNativeNativeMock({ platformOS: 'android' }, { AppState: appState.appState }));
    vi.useFakeTimers();
    const listeners = new Set<() => void>();
    const uninstall = installOptionalNativeModuleForTests('HappierNetworkPath', {
        addListener(event: string, listener: () => void) {
            expect(event).toBe('defaultPathChanged');
            listeners.add(listener);
            return { remove: () => listeners.delete(listener) };
        },
    });
    const fetchPort = await import('@/utils/system/runtimeFetch');
    const pool = await import('./serverReachabilitySupervisorPool');
    let restored = false;
    const request = vi.fn(async () => restored
        ? new Response(null, { status: 200 })
        : new Response(null, { status: 503, headers: { 'Retry-After': '30' } }));
    fetchPort.setRuntimeFetch(request);
    const home = 'https://home.example.test';
    let phase: string | null = null;
    const unsubscribe = pool.subscribeServerReachabilityState(home, (state) => { phase = state.phase; });
    try {
        await pool.startServerReachabilitySupervisor({ serverUrl: home, token: null });
        expect(phase).toBe('offline');
        expect(request).toHaveBeenCalledTimes(1);

        restored = true;
        pool.setServerReachabilityNetworkAllowed(false);
        listeners.forEach(listener => listener());
        await vi.advanceTimersByTimeAsync(200);
        expect(request).toHaveBeenCalledTimes(1);

        pool.setServerReachabilityNetworkAllowed(true);
        // A retained socket or request can leave networking allowed while the app is backgrounded.
        appState.emit('background');
        listeners.forEach(listener => listener());
        await vi.advanceTimersByTimeAsync(200);
        expect(request).toHaveBeenCalledTimes(1);

        appState.emit('active');
        listeners.forEach(listener => listener());
        await vi.advanceTimersByTimeAsync(200);
        expect(phase).toBe('online');
        expect(request).toHaveBeenCalledTimes(2);
    } finally {
        unsubscribe();
        pool.setServerReachabilityNetworkAllowed(true);
        await pool.resetServerReachabilitySupervisors();
        fetchPort.resetRuntimeFetch();
        uninstall();
    }
});

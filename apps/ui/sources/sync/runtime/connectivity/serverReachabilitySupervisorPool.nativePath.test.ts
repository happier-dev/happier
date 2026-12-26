import { afterEach, expect, it, vi } from 'vitest';

import { installOptionalNativeModuleForTests } from '@/dev/expoModulesCoreStub';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createReactNativeAppStateEmitter } from '@/dev/testkit/mocks/reactNative';

afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock('react-native');
    vi.doUnmock('@/sync/runtime/homeClientCertificates/native');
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

it.each(['android', 'ios'] as const)('uses the new native route for the next certificate readiness probe on %s', async platformOS => {
    const appState = createReactNativeAppStateEmitter('active');
    vi.doMock('react-native', async () => (
        await import('@/dev/testkit/mocks/reactNative')
    ).createReactNativeNativeMock({ platformOS }, { AppState: appState.appState }));
    vi.useFakeTimers();

    const listeners = new Set<() => void>();
    const uninstall = installOptionalNativeModuleForTests('HappierNetworkPath', {
        addListener(_event: string, listener: () => void) {
            listeners.add(listener);
            return { remove: () => listeners.delete(listener) };
        },
    });
    let selectedRoute = 'office';
    let pooledRoute = selectedRoute;
    const finishRetirement = createDeferred<void>();
    // The native pool keeps a working connection on its original route until idle connections retire.
    vi.doMock('@/sync/runtime/homeClientCertificates/native', () => ({ homeClientCertificateNative: {
        async prepareBinding() { return { status: 'ready', bindingId: 'approved' }; },
        async startEndpoint() { return { handle: 'protected-home', port: 49_164, capability: 'local-only' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
        async retireUpstreamConnections(handles: readonly string[]) {
            await finishRetirement.promise;
            if (handles.includes('protected-home')) pooledRoute = selectedRoute;
        },
    } }));

    const fetchPort = await import('@/utils/system/runtimeFetch');
    const pool = await import('./serverReachabilitySupervisorPool');
    const { prepareHomeClientCertificateEndpoint } = await import('@/sync/runtime/homeClientCertificates/runtime');
    const home = 'https://certificate-home.example.test';
    const certificateEndpoint = await prepareHomeClientCertificateEndpoint(home, null);
    if (!certificateEndpoint) throw new Error('Test Home did not acquire its certificate');
    const probedRoutes: string[] = [];
    fetchPort.setRuntimeFetch(async (input, init) => {
        expect(String(input)).toBe('http://127.0.0.1:49164/health');
        expect(new Headers(init?.headers).get('x-happier-home-client-certificate-admission')).toBe('local-only');
        probedRoutes.push(pooledRoute);
        return new Response(null, { status: 200 });
    });

    try {
        await pool.startServerReachabilitySupervisor({ serverUrl: home, token: null, certificateEndpoint });
        expect(probedRoutes).toEqual(['office']);
        selectedRoute = 'mobile';
        listeners.forEach(listener => listener());
        await vi.advanceTimersByTimeAsync(200);
        expect(probedRoutes).toEqual(['office']);

        finishRetirement.resolve();
        await vi.advanceTimersByTimeAsync(200);
        expect(probedRoutes).toEqual(['office', 'mobile']);
    } finally {
        finishRetirement.resolve();
        await pool.resetServerReachabilitySupervisors();
        await certificateEndpoint.endpoint.release();
        fetchPort.resetRuntimeFetch();
        uninstall();
    }
});

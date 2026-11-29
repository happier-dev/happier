import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const globalWithDev = globalThis as typeof globalThis & { __DEV__?: boolean };
let previousDev: boolean | undefined;

const platform = vi.hoisted(() => ({ OS: 'node' as string }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { get OS() { return platform.OS; } } });
});

vi.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => null }));
vi.mock('expo-constants', () => ({
    default: {
        get expoConfig() {
            return { extra: { app: manifestAppExtra.app } };
        },
    },
}));

const manifestAppExtra = vi.hoisted(() => ({ app: {} as Record<string, unknown> }));

const { loadAppConfig } = await import('./appConfig');

describe('loadAppConfig (socket transport policy)', () => {
    const previousEnv = process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET;

    beforeEach(() => {
        previousDev = globalWithDev.__DEV__;
        globalWithDev.__DEV__ = false;
        manifestAppExtra.app = {};
        platform.OS = 'node';
        // The suite asserts defaults, so a shell-provided override must not leak in; afterEach
        // restores the original value.
        delete process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET;
    });

    afterEach(() => {
        if (previousDev === undefined) delete globalWithDev.__DEV__;
        else globalWithDev.__DEV__ = previousDev;
        if (previousEnv === undefined) delete process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET;
        else process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET = previousEnv;
    });

    it.each(['android', 'ios', 'web'])('keeps polling available by default on %s', (os) => {
        platform.OS = os;
        expect(loadAppConfig().socketForceWebsocketOnly).toBeUndefined();
    });

    it('honors explicit manifest choices', () => {
        platform.OS = 'android';
        manifestAppExtra.app = { socketForceWebsocketOnly: false };
        expect(loadAppConfig().socketForceWebsocketOnly).toBe(false);
        manifestAppExtra.app = { socketForceWebsocketOnly: true };
        platform.OS = 'ios';
        expect(loadAppConfig().socketForceWebsocketOnly).toBe(true);
    });

    it('lets the environment restore polling over an explicit WebSocket-only manifest', () => {
        platform.OS = 'android';
        manifestAppExtra.app = { socketForceWebsocketOnly: true };
        process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET = '0';
        expect(loadAppConfig().socketForceWebsocketOnly).toBe(false);
    });
});

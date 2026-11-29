import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const globalWithDev = globalThis as typeof globalThis & { __DEV__?: boolean };
let previousDev: boolean | undefined;

const platformState = vi.hoisted(() => ({ os: 'node' }));

vi.mock('react-native', () => ({
    Platform: {
        get OS() {
            return platformState.os;
        },
    },
}));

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

describe('loadAppConfig (socketForceWebsocketOnly Android default)', () => {
    const previousEnv = process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET;

    beforeEach(() => {
        previousDev = globalWithDev.__DEV__;
        globalWithDev.__DEV__ = false;
        manifestAppExtra.app = {};
        platformState.os = 'node';
    });

    afterEach(() => {
        if (previousDev === undefined) delete globalWithDev.__DEV__;
        else globalWithDev.__DEV__ = previousDev;
        if (previousEnv === undefined) delete process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET;
        else process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET = previousEnv;
    });

    it('defaults Android to websocket-only sockets', () => {
        platformState.os = 'android';
        expect(loadAppConfig().socketForceWebsocketOnly).toBe(true);
    });

    it('keeps polling upgrades on other platforms', () => {
        platformState.os = 'ios';
        expect(loadAppConfig().socketForceWebsocketOnly).toBeUndefined();
        platformState.os = 'web';
        expect(loadAppConfig().socketForceWebsocketOnly).toBeUndefined();
    });

    it('lets the manifest override the Android default in either direction', () => {
        platformState.os = 'android';
        manifestAppExtra.app = { socketForceWebsocketOnly: false };
        expect(loadAppConfig().socketForceWebsocketOnly).toBe(false);
        manifestAppExtra.app = { socketForceWebsocketOnly: true };
        platformState.os = 'ios';
        expect(loadAppConfig().socketForceWebsocketOnly).toBe(true);
    });

    it('lets EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET disable websocket-only on Android', () => {
        platformState.os = 'android';
        process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET = '0';
        try {
            expect(loadAppConfig().socketForceWebsocketOnly).toBe(false);
        } finally {
            delete process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET;
        }
    });
});

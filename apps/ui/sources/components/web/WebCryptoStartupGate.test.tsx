import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as SplashScreen from 'expo-splash-screen';

import { WebCryptoStartupGate } from './WebCryptoStartupGate';
import { renderScreen } from '@/dev/testkit';

vi.mock('expo-splash-screen', () => ({
    hideAsync: vi.fn(async () => {}),
}));

(
    globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT?: boolean;
    }
).IS_REACT_ACT_ENVIRONMENT = true;

type GlobalWithWindow = typeof globalThis & {
    window?: unknown;
    document?: unknown;
};

const originalCryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');

function setGlobalWindow(value: GlobalWithWindow['window']): void {
    Object.defineProperty(globalThis, 'window', {
        value,
        configurable: true,
        enumerable: true,
        writable: true,
    });
}

function setGlobalDocument(value: unknown): void {
    Object.defineProperty(globalThis, 'document', {
        value,
        configurable: true,
        enumerable: true,
        writable: true,
    });
}

function setGlobalCrypto(value: unknown): void {
    Object.defineProperty(globalThis, 'crypto', {
        value,
        configurable: true,
        enumerable: true,
        writable: true,
    });
}

afterEach(() => {
    vi.clearAllMocks();
    if (originalWindowDescriptor) {
        Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    } else {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete (globalThis as any).window;
    }

    if (originalDocumentDescriptor) {
        Object.defineProperty(globalThis, 'document', originalDocumentDescriptor);
    } else {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete (globalThis as any).document;
    }

    if (originalCryptoDescriptor) {
        Object.defineProperty(globalThis, 'crypto', originalCryptoDescriptor);
    } else {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete (globalThis as any).crypto;
    }
});

describe('WebCryptoStartupGate', () => {
    it('renders an unsupported screen and hides the splash screen when SubtleCrypto is unavailable', async () => {
        // Use a minimal window-like shape; cast is intentional for test-only DOM fixtures.
        setGlobalWindow({ location: { origin: 'http://192.168.1.50:8081' } } as any);
        // The HTML shell's launch classes, which keep its poster on screen until the launch ends.
        const shellClasses = new Set(['launch-shell', 'launch-planet']);
        setGlobalDocument({ documentElement: { classList: {
            contains: (name: string) => shellClasses.has(name), remove: (name: string) => shellClasses.delete(name) } } });
        setGlobalCrypto({});

        const screen = await renderScreen(
            <WebCryptoStartupGate>
                {React.createElement('View', { testID: 'gate-ok' })}
            </WebCryptoStartupGate>,
        );

        expect(screen.findByTestId('webcrypto-unsupported')).toBeTruthy();
        expect(screen.findByTestId('gate-ok')).toBeNull();
        expect(vi.mocked(SplashScreen.hideAsync)).toHaveBeenCalled();
        // The screen replaces the app, so the launch ends: the shell's poster does not sit over it.
        expect([...shellClasses]).toEqual(['launch-shell']);
    });

    it('renders children when SubtleCrypto is available', async () => {
        setGlobalWindow({ location: { origin: 'https://example.test' } } as any);
        setGlobalDocument({});
        setGlobalCrypto({
            subtle: {
                digest: () => Promise.resolve(new ArrayBuffer(0)),
                importKey: () => Promise.resolve({}),
                encrypt: () => Promise.resolve(new ArrayBuffer(0)),
                decrypt: () => Promise.resolve(new ArrayBuffer(0)),
            }
        });

        const screen = await renderScreen(
            <WebCryptoStartupGate>
                {React.createElement('View', { testID: 'gate-ok' })}
            </WebCryptoStartupGate>,
        );

        expect(screen.findByTestId('gate-ok')).toBeTruthy();
        expect(screen.findByTestId('webcrypto-unsupported')).toBeNull();
    });
});

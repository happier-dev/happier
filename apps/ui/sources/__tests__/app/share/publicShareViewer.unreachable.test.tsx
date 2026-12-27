import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderScreen } from '@/dev/testkit';
import React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createDesktopHostInternals, desktopHttpFrame } from '@/dev/testkit/harness/desktopHttpHost';
import { resolveTauriRuntimeFetch } from '@/utils/platform/tauri/transferFetch';
import { installPublicShareViewerCommonModuleMocks } from './publicShareViewerTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).expo = { EventEmitter: class { } };

// The default text mock spells each parameter, so the title shows which Home label it was given.
installPublicShareViewerCommonModuleMocks({
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
});

const serverFetchSpy = vi.fn();
vi.mock('@/sync/http/client', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/http/client')>();
    return { ...actual, serverFetch: serverFetchSpy };
});

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({ credentials: null }),
    useOptionalAuth: () => ({ isAuthenticated: false }),
}));

describe('PublicShareViewerScreen when its Home does not answer', () => {
    let PublicShareViewerScreen: typeof import('@/app/(app)/share/[token]').default;
    beforeAll(async () => {
        PublicShareViewerScreen = (await import('@/app/(app)/share/[token]')).default;
    }, 180_000);

    it('offers Retry when the desktop host refuses a connection', async () => {
        let connects = 0;
        const host = createDesktopHostInternals(({ command }) => {
            if (command !== 'desktop_http_fetch') throw new Error(`Unexpected desktop IPC: ${command}`);
            if (++connects === 1) return Promise.reject('desktop_http_connect_failed');
            return desktopHttpFrame({
                status: 404, statusText: 'Not Found', url: 'https://share.example.test/', headers: [], streamed: false,
            });
        });
        vi.stubGlobal('window', {
            ...globalThis.window,
            location: new URL('https://share.example.test/share/test-share'),
            __TAURI_INTERNALS__: host.internals,
        });
        serverFetchSpy.mockImplementation(async (path: string, init?: RequestInit) => {
            const url = new URL(path, 'https://share.example.test');
            const fetch = await resolveTauriRuntimeFetch(url);
            if (!fetch) throw new Error('Desktop transport was not selected');
            return fetch(url, init);
        });
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            screen = await renderScreen(React.createElement(PublicShareViewerScreen));
            await flushHookEffects();
            expect(connects).toBe(1);
            expect(screen.findByTestId('public-share-home-unavailable')).not.toBeNull();
            await screen.pressByTestIdAsync('public-share-retry');
            await flushHookEffects();
            expect(connects).toBe(2);
            expect(screen.findByTestId('public-share-home-unavailable')).toBeNull();
        } finally {
            await screen?.unmount();
            vi.unstubAllGlobals();
        }
    });

    it('names the unnamed Home as "this Home", never by its host, in the title and the sentence under it', async () => {
        serverFetchSpy.mockRejectedValue(new TypeError('Failed to fetch'));
        const screen = await renderScreen(React.createElement(PublicShareViewerScreen));
        try {
            await flushHookEffects();
            expect(screen.findByTestId('public-share-home-unavailable')).not.toBeNull();
            const text = screen.getTextContent();
            expect(text).toContain('welcome.homeUnreachableTitle(home=settingsAccount.thisHome)');
            expect(text).toContain('session.sharing.shareNotCheckedBody(home=settingsAccount.thisHome)');
        } finally {
            await screen.unmount();
        }
    });
});

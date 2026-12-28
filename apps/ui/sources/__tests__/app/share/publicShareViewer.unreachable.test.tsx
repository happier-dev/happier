// @vitest-environment jsdom

import { installShippedNativeFrameScheduler } from '@/dev/testkit/legend/shippedNativeLegendRuntime';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderScreen } from '@/dev/testkit';
import React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createDesktopHostInternals, desktopHttpFrame } from '@/dev/testkit/harness/desktopHttpHost';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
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
    return { ...actual, createServerFetchForActiveServer: () => serverFetchSpy };
});

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({ credentials: null }),
    useOptionalAuth: () => ({ isAuthenticated: false }),
}));

describe('PublicShareViewerScreen when its Home does not answer', () => {
    let PublicShareViewerScreen: typeof import('@/app/(app)/share/[token]').default;
    beforeAll(async () => {
        installDisconnectedServerSocketBoundary();
        await loadSyncSingletonForTests();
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

    it.each([
        { failure: 'transport', reuseVisit: true },
        { failure: 503, reuseVisit: true },
        { failure: 404, reuseVisit: false },
    ] as const)('handles admission on Retry after a first messages read failure ($failure)', async ({ failure, reuseVisit }) => {
        const metadataReads: string[] = [];
        const messagesGrants: Array<string | null> = [];
        serverFetchSpy.mockImplementation(async (path: string, init?: RequestInit) => {
            if (!path.endsWith('/messages')) {
                metadataReads.push(path);
                return Response.json({
                    session: {
                        id: 's1', seq: 1, encryptionMode: 'plain', metadataVersion: 1,
                        metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
                    },
                    owner: { username: 'alice', firstName: null, lastName: null, avatar: null },
                    accessLevel: 'view', encryptedDataKey: null, isConsentRequired: false,
                    messagesAccessToken: metadataReads.length === 1 ? 'admitted-visit' : 'renewed-visit',
                });
            }
            messagesGrants.push(new Headers(init?.headers).get('x-public-share-messages-access-token'));
            if (messagesGrants.length === 1) {
                if (failure === 'transport') throw new TypeError('Failed to fetch');
                const error = failure === 404 ? 'Public share not found or expired' : 'Service unavailable';
                return Response.json({ error }, { status: failure });
            }
            return Response.json({
                messages: [{
                    id: 'm1', seq: 1, localId: null, createdAt: 3, updatedAt: 3,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Recovered shared message' } } },
                }],
                hasMore: false,
            });
        });
        vi.useFakeTimers();
        const frameNames = ['requestAnimationFrame', 'cancelAnimationFrame'] as const;
        const frameDescriptors = frameNames.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
        frameNames.forEach(name => Reflect.deleteProperty(globalThis, name));
        installShippedNativeFrameScheduler();
        vi.stubGlobal('ResizeObserver', class {
            observe() {}
            unobserve() {}
            disconnect() {}
        });
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            screen = await renderScreen(React.createElement(PublicShareViewerScreen), {
                // Supply the viewport geometry expected by the real web list.
                createNodeMock(element) {
                    const node = document.createElement('div');
                    const style = element.props.style as React.CSSProperties | undefined;
                    const height = style?.overflowY === 'auto' || style?.overflow === 'auto' ? 600 : 120;
                    node.getBoundingClientRect = () => new DOMRect(0, 0, 800, height);
                    Object.defineProperties(node, {
                        clientHeight: { value: height }, clientWidth: { value: 800 }, scrollHeight: { value: 600 },
                    });
                    node.scrollTo = () => {};
                    return node;
                },
            });
            await flushHookEffects({ cycles: 4, turns: 2, frames: 2 });
            expect(messagesGrants).toEqual(['admitted-visit']);
            await screen.pressByTestIdAsync('public-share-retry');
            await flushHookEffects({ cycles: 4, turns: 2, frames: 2 });
            const metadataPath = '/v1/public-share/tok-1';
            expect(metadataReads).toEqual(reuseVisit ? [metadataPath] : [metadataPath, metadataPath]);
            expect(messagesGrants).toEqual(['admitted-visit', reuseVisit ? 'admitted-visit' : 'renewed-visit']);
            expect(screen.findByTestId('public-share-home-unavailable')).toBeNull();
            expect(screen.getTextContent()).toContain('session.sharing.publicReadOnlyTitle');
            expect(screen.getTextContent()).toContain('Recovered shared message');
        } finally {
            await screen?.unmount();
            vi.clearAllTimers();
            vi.useRealTimers();
            vi.unstubAllGlobals();
            frameNames.forEach((name, index) => {
                const descriptor = frameDescriptors[index];
                if (descriptor) Object.defineProperty(globalThis, name, descriptor);
                else Reflect.deleteProperty(globalThis, name);
            });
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

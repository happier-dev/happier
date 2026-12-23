import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderScreen } from '@/dev/testkit';
import React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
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

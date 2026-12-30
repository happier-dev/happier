import * as React from 'react';
import { expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

it.each(['plain', 'e2ee'] as const)('opens Developer Tools for a %s Account', async (mode) => {
    await homes.reset();
    const credentials = { token: createAccountTokenForTests('developer') };
    await homes.addHome({
        name: 'Development Home',
        serverUrl: 'https://development-home.test',
        accountId: 'developer',
        credentials,
        accountEncryptionMode: mode,
    });
    const { sync } = await import('@/sync/syncEngine');
    const { Encryption } = await import('@/sync/encryption/encryption');
    const { default: DevScreen } = await import('@/app/(app)/dev');
    const previousEncryption = sync.encryption;
    const encryption = mode === 'e2ee' ? await Encryption.create(new Uint8Array(32).fill(13)) : null;
    sync.encryption = encryption;
    try {
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><DevScreen /></InjectedAuthProvider>);
        try {
            expect(screen.getTextContent()).toContain('API Endpoint');
            if (encryption) {
                await vi.waitFor(() => {
                    expect(screen.getTextContent()).toContain('Anonymous ID');
                    expect(screen.getTextContent()).toContain(encryption.anonID);
                });
            } else {
                expect(screen.getTextContent()).not.toContain('Anonymous ID');
            }
        } finally {
            await screen.unmount();
        }
    } finally {
        sync.encryption = previousEncryption;
    }
});

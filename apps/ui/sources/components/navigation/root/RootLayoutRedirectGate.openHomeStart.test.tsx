/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { renderScreen } from '@/dev/testkit';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

installTokenStorageWebPlatformMocks();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/' }).module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: false }).module);

await initializeRealAppRuntimeForTests();
const { WebServerOverrideGate } = await import('./RootLayoutRedirectGate');

let home: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
afterEach(async () => {
    await home?.dispose();
    home = undefined;
    window.history.replaceState(null, '', '/');
});

it.each([
    // The key was replaced on another device: the Home answers, and this device cannot open the Account.
    { title: 'this device cannot open the Account', verdict: 'failed', currentness: (token: string) => Response.json(
        createAccountEncryptionCurrentnessFixtureForCredentials({ token, secret: Buffer.alloc(32, 8).toString('base64url') })) },
    { title: 'the Home does not answer', verdict: 'offline', currentness: () => { throw new TypeError('Failed to fetch'); } },
])('leaves the failure to the open Home\u2019s own page when its link is opened and $title', async ({ verdict, currentness }) => {
    const serverUrl = `https://open-home-${verdict}.example.test`;
    const accountId = `open-home-${verdict}`;
    const token = createAccountTokenForTests(accountId);
    const credentials = { token, secret: Buffer.alloc(32, 7).toString('base64url') };
    home = await restoreServerAccountForTest({
        serverUrl, accountId, credentials, retainFailedColdRestore: true, requestOwnsReachabilityProbes: true,
        request: async input => {
            if (new URL(String(input)).pathname === '/v1/account/encryption/currentness') return currentness(token);
            if (verdict === 'offline') throw new TypeError('Failed to fetch');
            return null;
        },
    });
    window.history.replaceState(null, '', `/?server=${encodeURIComponent(serverUrl)}&tab=work`);
    const { AuthProvider } = await import('@/auth/context/AuthContext');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverProfiles');
    const { readHomeAdmission } = await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
    const { Modal } = await import('@/modal');
    const confirm = vi.mocked(Modal.confirm);
    confirm.mockClear();
    const Shell = () => React.createElement('Shell');

    const screen = await renderScreen(<AuthProvider initialCredentials={credentials}>
        <WebServerOverrideGate><Shell /></WebServerOverrideGate>
    </AuthProvider>);
    try {
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(window.location.search).toBe('?tab=work');
        }, { timeout: 30_000 });

        // The verdict the Home's own page shows, with its Retry, and no second question over it.
        expect(readHomeAdmission(getActiveServerSnapshot())?.verdict).toMatchObject({ kind: verdict, retryable: true });
        expect(confirm).not.toHaveBeenCalled();
        expect(screen.root.findAllByType(Shell)).toHaveLength(1);
    } finally {
        await screen.unmount();
    }
});

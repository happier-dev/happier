import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The static storage graph reaches the Socket.IO transport; register its external boundary before any import.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { AppPresentationPlatformProvider } from '@/components/ui/presentation/AppPresentationPlatformProvider';
import type { Profile } from '@/sync/domains/profiles/profile';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { homeCollectionHref } from '@/components/settings/server/collection/homeCollectionModel';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';

installDisconnectedServerSocketBoundary();
// One spy for every router the module mock builds, so the screen's own router is always the one asked.
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push: navigation.push } }).module;
    },
});

// A device that can hold a Home certificate (the iOS keychain / Android KeyChain module) is the boundary: it keeps
// nothing here, and the section only asks whether this device has one.
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async readBinding() { return null; },
        async readManagedOrganizationPolicy() { return null; },
        async readManagedBinding() { return { status: 'failed', code: 'client_certificate_unavailable' }; },
        async choose() { return { status: 'cancelled' }; },
        async cancel() {},
        async removeBinding() { return { status: 'removed', previousBindingId: null }; },
        async prepareBinding() { return { status: 'unbound' }; },
        async startEndpoint() { return { handle: 'fixture', capability: 'local-only', port: 49152 }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
        addListener() { return { remove() {} }; },
    },
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { Modal } = await import('@/modal');
const { AccountSessionSecuritySection } = await import('./AccountSessionSecuritySection');

// What a Home's Account profile says of a linked certificate: only that there is one (`projectLinkedProvider`).
const linkedCertificate: Profile['linkedProviders'] = [{
    id: 'mtls', login: null, displayName: null, avatarUrl: null, profileUrl: null, showOnProfile: false,
}];

describe('Account Sessions for an Account that signs in with a certificate', () => {
    let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
    let restoreExecutor: (() => void) | undefined;
    beforeEach(async () => {
        await loadSyncSingletonForTests();
        installHomeGovernanceBoundaries(homes);
        restoreExecutor = await installRealActionExecutorModuleLoader();
    });
    afterEach(async () => {
        await account?.dispose();
        retireActiveServerAccountScopeLifetime();
        storage.getState().clearProfileScope();
        standardCleanup();
        restoreExecutor?.();
        await homes.reset();
    });

    async function render(linkedProviders: Profile['linkedProviders']) {
        // The Home answers the Account's own profile; the App reads it as it signs in.
        const homeId = await homes.addHome({ name: 'Harbor', serverUrl: 'https://harbor.example.test', accountId: 'account-a' });
        homes.answer(homeId, 'GET /v1/account/profile', { body: AccountProfileSchema.parse({ id: 'account-a', linkedProviders }) });
        account = await restoreServerAccountForTest({ serverUrl: 'https://harbor.example.test', accountId: 'account-a', request: homes.request });
        storage.getState().activateProfileScope({ serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' });
        const screen = await renderScreen(
            <AppPresentationPlatformProvider>
                <AuthProvider initialCredentials={account.credentials}>
                    <AccountSessionSecuritySection />
                </AuthProvider>
            </AppPresentationPlatformProvider>,
        );
        await vi.waitFor(() => expect(storage.getState().profile).toMatchObject({ id: 'account-a', linkedProviders }));
        return screen;
    }

    it('says where a lost device’s certificate is replaced or removed, and opens that Home', async () => {
        const screen = await render(linkedCertificate);
        await vi.waitFor(() => expect(screen.findByTestId('settings-account-lost-device-this-device')).not.toBeNull());
        await act(async () => { screen.findByTestId('settings-account-lost-device-this-device')?.props.onPress(); });
        expect(navigation.push).toHaveBeenCalledWith(homeCollectionHref(getActiveServerSnapshot().serverId));
    });

    it('shows no lost-device note for an Account without a certificate', async () => {
        const screen = await render([]);
        expect(screen.findAllByTestId('settings-account-sign-out-everywhere').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('settings-account-lost-device')).toHaveLength(0);
    });

    it('tells Sign out everywhere that a device still holding the certificate can sign in again', async () => {
        const confirm = vi.mocked(Modal.confirm);
        confirm.mockClear();
        const screen = await render(linkedCertificate);
        await act(async () => { screen.pressByTestId('settings-account-sign-out-everywhere'); });
        await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
        expect(confirm.mock.calls[0]?.[1]).toContain('settingsAccount.signOutEverywhereCertificate');
    });
});

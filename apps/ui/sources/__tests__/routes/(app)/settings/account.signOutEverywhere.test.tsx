import { getServerFetchUrl } from '@/dev/testkit/mocks/serverFetch';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import {
    renderSettingsView,
    standardCleanup,
} from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { profileDefaults } from '@/sync/domains/profiles/profile';

import { createAccountFeaturesResponse, isFeaturesRequest } from './account.testHelpers';
import {
    installAccountSettingsRouteModuleMocks,
} from './accountSettingsRouteTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native-reanimated', () => ({}));

const account = vi.hoisted(() => ({
    signOutEverywhereSupported: true,
    loginWithCredentials: vi.fn(async () => {}),
    signOutEverywhere: vi.fn(),
    alertAsync: vi.fn(async () => {}),
}));

// The requests behind it are covered by its own test.
vi.mock('@/sync/ops/account/signOutEverywhere', () => ({ signOutEverywhere: account.signOutEverywhere }));

installAccountSettingsRouteModuleMocks({
    modalModule: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            confirmResult: true,
            spies: { alertAsync: account.alertAsync },
        }).module;
    },
});

vi.mock('expo-camera', () => ({
    useCameraPermissions: () => [{ granted: true }, async () => ({ granted: true })],
    CameraView: {
        isModernBarcodeScannerAvailable: false,
        onModernBarcodeScanned: () => ({ remove: () => {} }),
        launchScanner: () => {},
        dismissScanner: async () => {},
    },
}));

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({
        isAuthenticated: true,
        credentials: { token: 't', secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
        logout: vi.fn(),
        loginWithCredentials: account.loginWithCredentials,
    }),
}));

vi.mock('@/hooks/auth/useConnectAccount', () => ({
    useConnectAccount: () => ({
        connectAccount: vi.fn(),
        isLoading: false,
    }),
}));

vi.mock('@/hooks/server/useFriendsEnabled', () => ({
    useFriendsEnabled: () => false,
}));

vi.mock('@/hooks/server/useFriendsIdentityReadiness', () => ({
    useFriendsIdentityReadiness: () => ({
        isReady: true,
        isLoadingFeatures: false,
        reason: null,
        requiredProviderId: null,
        requiredProviderDisplayName: null,
        requiredProviderConnected: false,
        requiredProviderLogin: null,
        gate: { isReady: true, gateVariant: 'none' },
    }),
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => featureId === 'auth.signOutEverywhere' && account.signOutEverywhereSupported,
}));

vi.mock('@/components/account/ProviderIdentityItems', () => ({
    ProviderIdentityItems: () => null,
}));

const credentials = { token: 't', secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };

describe('Settings → Account sign out everywhere', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        account.signOutEverywhereSupported = true;
        account.loginWithCredentials.mockClear();
        account.signOutEverywhere.mockReset();
        account.alertAsync.mockClear();
        standardCleanup();
    });

    async function renderAccount() {
        storage.getState().applyProfile({ ...profileDefaults, linkedProviders: [], username: null });
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const url = getServerFetchUrl(input).pathname;
            if (isFeaturesRequest(url)) return { ok: true, json: async () => createAccountFeaturesResponse() };
            throw new Error(`Unexpected fetch: ${url}`);
        }) as unknown as typeof fetch);
        const { default: AccountScreen } = await import('@/app/(app)/settings/account');
        return await renderSettingsView(<AccountScreen />);
    }

    it('is hidden when the server does not support it', async () => {
        account.signOutEverywhereSupported = false;
        const screen = await renderAccount();
        expect(screen.findRowByTitle('settingsAccount.signOutEverywhere')).toBeFalsy();
    });

    it.each([
        ['confirmed', { confirmed: true, token: 'new' }, [[{ ...credentials, token: 'new' }]], 'settingsAccount.signOutEverywhereDone'],
        ['unconfirmed but signed in again', { confirmed: false, token: 'again' }, [[{ ...credentials, token: 'again' }]], 'common.error'],
        ['refused', { confirmed: false, token: null }, [], 'common.error'],
    ])('keeps this device signed in and reports the truth when %s', async (_case, result, stored, title) => {
        account.signOutEverywhere.mockResolvedValue(result);
        const screen = await renderAccount();
        await act(async () => {
            await screen.findRowByTitle('settingsAccount.signOutEverywhere')?.props.onPress?.();
        });

        expect(account.signOutEverywhere).toHaveBeenCalledWith(credentials);
        expect(account.loginWithCredentials.mock.calls).toEqual(stored);
        expect(account.alertAsync).toHaveBeenLastCalledWith(title, expect.any(String));
    });
});

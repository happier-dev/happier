import React from 'react';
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
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { AppPresentationPlatformProvider } from '@/components/ui/presentation/AppPresentationPlatformProvider';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { AccountSessionsSignOutEverywhereServerOutputV1Schema, ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSessions';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';
import { act } from 'react-test-renderer';

installDisconnectedServerSocketBoundary();
// Settings search opens the page with `?setting=<anchor>`; the route's params are the boundary.
const routeParams = vi.hoisted(() => ({ value: {} as Record<string, string> }));
installSettingsViewCommonModuleMocks({ storage: 'real', router: async () => ({ useLocalSearchParams: () => routeParams.value }) });
vi.doUnmock('@/modal');
// Focus and dismissable-layer listeners belong to the browser; modal ownership stays real.
vi.mock('@/utils/web/radixCjs', async importOriginal => {
    const actual = await importOriginal<typeof import('@/utils/web/radixCjs')>();
    const Inline = (props: React.PropsWithChildren) => props.children;
    return { ...actual, requireRadixDismissableLayer: () => ({ Root: Inline, Branch: Inline }), requireRadixFocusScope: () => ({ Root: Inline }) };
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal');

describe('Account session Security confirmation', () => {
    let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
    let restoreExecutor: (() => void) | undefined;
    let homeId: string;
    beforeEach(async () => {
        await loadSyncSingletonForTests();
        installHomeGovernanceBoundaries(homes);
        restoreExecutor = await installRealActionExecutorModuleLoader();
        homeId = await homes.addHome({ name: 'Sign-out Home', serverUrl: 'https://sign-out-home.example.test', accountId: 'account-a' });
        homes.answer(homeId, ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1, {
            body: AccountSessionsSignOutEverywhereServerOutputV1Schema.parse({ status: 'signed_out' }),
        });
        // A real applied Home and Account: the confirmation binds to them.
        account = await restoreServerAccountForTest({ serverUrl: 'https://sign-out-home.example.test', accountId: 'account-a', request: homes.request });
        storage.getState().activateProfileScope({ serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' });
    });
    afterEach(async () => {
        await account?.dispose();
        retireActiveServerAccountScopeLifetime();
        storage.getState().clearProfileScope();
        standardCleanup();
        restoreExecutor?.();
        await homes.reset();
    });

    async function openConfirmation(lifecycle?: { dismissSection?: () => void }) {
        const { AccountSessionSecuritySection } = await import('./AccountSessionSecuritySection');
        function Section() {
            const [visible, setVisible] = React.useState(true);
            if (lifecycle) lifecycle.dismissSection = () => setVisible(false);
            return visible ? <AccountSessionSecuritySection /> : null;
        }
        const screen = await renderScreen(
            <AppPresentationPlatformProvider>
                <AuthProvider initialCredentials={account.credentials}>
                    <ModalProvider><Section /></ModalProvider>
                </AuthProvider>
            </AppPresentationPlatformProvider>,
        );
        await act(async () => { screen.pressByTestId('settings-account-sign-out-everywhere'); });
        return screen;
    }

    it('retires the confirmation when its section closes with zero logout requests', async () => {
        const lifecycle: { dismissSection?: () => void } = {};
        const screen = await openConfirmation(lifecycle);
        expect(screen.findByTestId('web-modal-confirm')).not.toBeNull();
        await act(async () => lifecycle.dismissSection?.());
        await vi.waitFor(() => expect(screen.findAllByTestId('web-modal-confirm')).toHaveLength(0));
        expect(homes.requestsFor(ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1)).toHaveLength(0);
    });

    it('asks the person to have saved the recovery key this device removes', async () => {
        const credentials = { token: account.credentials.token, secret: 'A'.repeat(43) };
        await account.dispose();
        homes.answer(homeId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
        account = await restoreServerAccountForTest({ serverUrl: 'https://sign-out-home.example.test', accountId: 'account-a', request: homes.request, credentials });
        storage.getState().activateProfileScope({ serverId: getActiveServerSnapshot().serverId, accountId: 'account-a' });
        const screen = await openConfirmation();
        expect(screen.getTextContent()).toContain('settingsAccount.deviceSignIns.logoutRemovesRecoveryKey');
    });

    it('names no key when this device holds none', async () => {
        const screen = await openConfirmation();
        expect(screen.findByTestId('web-modal-confirm')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('settingsAccount.deviceSignIns.logoutRemoves');
    });

    it('keeps this device signed in when the person cancels after selecting API-token revocation', async () => {
        const screen = await openConfirmation();
        await screen.pressByTestIdAsync('web-modal-confirm-toggle');
        await screen.pressByTestIdAsync('web-modal-cancel');
        expect(homes.requestsFor(ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1)).toHaveLength(0);
        await expect(TokenStorage.getCredentialsForServerUrl(account.home.serverUrl, { serverId: account.serverId })).resolves.toEqual(account.credentials);
    });

    it('does not apply an old Account confirmation to the newly active Account', async () => {
        const screen = await openConfirmation();
        await act(async () => {
            storage.getState().activateProfileScope({ serverId: getActiveServerSnapshot().serverId, accountId: 'account-b' });
        });
        // The question belongs to the Account that opened it: the switch withdraws it, and a press landing on the
        // closing dialog answers nothing.
        await screen.pressByTestIdAsync('web-modal-confirm');
        await vi.waitFor(() => expect(screen.findAllByTestId('web-modal-confirm')).toHaveLength(0));
        expect(homes.requestsFor(ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1)).toHaveLength(0);
        await expect(TokenStorage.getCredentialsForServerUrl(account.home.serverUrl, { serverId: account.serverId })).resolves.toEqual(account.credentials);
        expect(screen.findHostByTestId('settings-account-sign-out-everywhere')?.props.accessibilityState).not.toMatchObject({ busy: true });
    });

    it('reveals only the Sign out everywhere section from search, never the devices sheet above it (D25)', async () => {
        const { ACCOUNT_SECURITY_SETTINGS } = await import('./accountSecuritySettings');
        const { signOutEverywhere, signedInDevices } = ACCOUNT_SECURITY_SETTINGS.settings;
        routeParams.value = { setting: signOutEverywhere.anchor };
        try {
            const { AccountSessionSecuritySection } = await import('./AccountSessionSecuritySection');
            const screen = await renderScreen(
                <AppPresentationPlatformProvider>
                    <AuthProvider initialCredentials={account.credentials}>
                        <ModalProvider><AccountSessionSecuritySection /></ModalProvider>
                    </AuthProvider>
                </AppPresentationPlatformProvider>,
            );
            const revealed = screen.findAll(node => node.props.nativeID === `setting-${signOutEverywhere.anchor}`)[0];
            expect(revealed).toBeDefined();
            expect(revealed!.findAll(node => node.props.testID === 'settings-account-sign-out-everywhere-section').length).toBeGreaterThan(0);
            // The devices row is its own setting: the reveal and its highlight cover the section being asked for only.
            expect(revealed!.findAll(node => node.props.nativeID === `setting-${signedInDevices.anchor}`)).toHaveLength(0);
            expect(screen.findAll(node => node.props.nativeID === `setting-${signedInDevices.anchor}`).length).toBeGreaterThan(0);
        } finally {
            routeParams.value = {};
        }
    });

    it.each([false, true])('signs out after one confirmation with saved Ask and the checkbox decision (%s)', async revokeApiTokens => {
        await homes.requireUiApproval(homeId, 'account.sessions.signOutEverywhere');
        const screen = await openConfirmation();
        expect(screen.findHostByTestId('web-modal-confirm')).not.toBeNull();
        if (revokeApiTokens) await screen.pressByTestIdAsync('web-modal-confirm-toggle');
        await screen.pressByTestIdAsync('web-modal-confirm');
        await vi.waitFor(async () => expect(await TokenStorage.getCredentialsForServerUrl(account.home.serverUrl, { serverId: account.serverId })).toBeNull());
        expect(homes.requestsFor(ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1)).toEqual([
            expect.objectContaining({ input: revokeApiTokens ? { revokeApiTokens: true } : {} }),
        ]);
        expect(screen.findAllByTestId('web-modal-confirm')).toHaveLength(0);
    });
});

import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { installBrowserClipboardBoundary, renderScreen, standardCleanup } from '@/dev/testkit';
import { formatRecoveryKeyForDisplay } from '@/auth/recovery/secretKeyBackup';
import { resolveHomeDisplayAddressForUrl } from '@/components/settings/server/homeDisplayName';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { t } from '@/text';
import { preparePasswordCredentialMaterialV1 } from '@/auth/password/preparePasswordCredential';
import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import sodium from '@/encryption/libsodium.lib';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { AccountRecoveryKeyItem } = await import('./AccountRecoveryKeyItem');
const { Modal } = await import('@/modal');
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

// A 32-byte recovery secret, as a legacy credential holds it (base64url).
const LOCAL_SECRET = 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA';
const UNLOCKED_SECRET = new Uint8Array(32).fill(7);

const boundary = vi.hoisted(() => ({
    clipboard: [] as string[],
}));
const modal = vi.hoisted(() => ({
    alert: vi.fn(),
    confirm: vi.fn<() => Promise<boolean>>(),
    show: vi.fn((_config: unknown) => 'modal-id'),
}));

vi.mock('expo-clipboard', () => ({
    setStringAsync: async (value: string) => { boundary.clipboard.push(value); return true; },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

let credentials: AuthCredentials;
beforeEach(async () => {
    installHomeGovernanceBoundaries(homes);
    credentials = { token: createAccountTokenForTests('account-a'), secret: LOCAL_SECRET };
    boundary.clipboard = [];
    installBrowserClipboardBoundary(async text => { boundary.clipboard.push(text); });
    await homes.addHome({ name: 'Recovery Home', serverUrl: 'https://account-recovery.example.test', accountId: 'account-a', credentials });
    modal.alert.mockReset();
    modal.confirm.mockReset().mockResolvedValue(true);
    modal.show.mockReset().mockReturnValue('modal-id');
    // Replaced on the real owner: a module mock is skipped by screens the modal package itself loads.
    Object.assign(Modal, modal);
});
afterEach(async () => { standardCleanup(); await homes.reset(); });

async function renderRecoveryItem(props: React.ComponentProps<typeof AccountRecoveryKeyItem>) {
    return renderScreen(<AuthProvider initialCredentials={credentials}><AccountRecoveryKeyItem {...props} /></AuthProvider>);
}

it('keeps the key masked until revealed, and forgets it again when hidden', async () => {
    const formatted = formatRecoveryKeyForDisplay(LOCAL_SECRET);
    const screen = await renderRecoveryItem({ recoveryEmail: null });

    expect(screen.getTextContent()).not.toContain(formatted);
    await screen.pressByTestIdAsync('settings-account-recovery-key-reveal');
    expect(screen.getTextContent()).toContain(formatted);
    // The shown key says what it is for; no question comes before it.
    expect(screen.getTextContent()).toContain(t('settingsAccount.backupDescription'));
    expect(modal.confirm).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('settings-account-recovery-key-reveal');
    expect(screen.getTextContent()).not.toContain(formatted);
});

it.each(['home', 'account_service'] as const)('masks the %s key again when its retained tab is left', async kind => {
    const source = kind === 'account_service'
        ? { kind, request: async () => new Response('{}'), address: null }
        : undefined;
    const key = formatRecoveryKeyForDisplay(source ? UNLOCKED_SECRET : LOCAL_SECRET);
    const tab = (presented: boolean) => <AuthProvider initialCredentials={credentials}>
        <PluginSurfaceFocusEligibilityProvider active={presented}>
            <AccountRecoveryKeyItem recoveryEmail={null} source={source} />
        </PluginSurfaceFocusEligibilityProvider>
    </AuthProvider>;
    const screen = await renderScreen(tab(true));
    await screen.pressByTestIdAsync('settings-account-recovery-key-reveal');
    if (source) {
        const unlock = modal.show.mock.lastCall?.[0] as { props: { onUnlocked(secret: Uint8Array): Promise<void> } };
        await React.act(async () => { await unlock.props.onUnlocked(UNLOCKED_SECRET.slice()); });
    }
    expect(screen.getTextContent()).toContain(key);
    await screen.update(tab(false));
    await screen.update(tab(true));
    expect(screen.getTextContent()).not.toContain(key);
    expect(screen.findByTestId('settings-account-recovery-key-reveal')).not.toBeNull();
});

it('copies the formatted key at the press and keeps it masked', async () => {
    const screen = await renderRecoveryItem({ recoveryEmail: null });

    await screen.pressByTestIdAsync('settings-account-recovery-key-copy');

    expect(boundary.clipboard).toEqual([formatRecoveryKeyForDisplay(LOCAL_SECRET)]);
    expect(screen.getTextContent()).not.toContain(formatRecoveryKeyForDisplay(LOCAL_SECRET));
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key-copied')).not.toBeNull());
});

it('asks for the sign-in password before revealing a key this device does not hold', async () => {
    const pair = sodium.crypto_box_seed_keypair(new Uint8Array(32).fill(7));
    credentials = { token: createAccountTokenForTests('account-a'), encryption: { publicKey: encodeBase64(pair.publicKey), machineKey: encodeBase64(pair.privateKey) } };
    const screen = await renderRecoveryItem({ recoveryEmail: 'person@example.test' });

    await screen.pressByTestIdAsync('settings-account-recovery-key-reveal');
    expect(modal.show).toHaveBeenCalledTimes(1);
    expect(screen.getTextContent()).not.toContain(formatRecoveryKeyForDisplay(UNLOCKED_SECRET));

    const unlock = modal.show.mock.calls[0]![0] as { props: { onUnlocked: (secret: Uint8Array) => Promise<void> } };
    await React.act(async () => { await unlock.props.onUnlocked(UNLOCKED_SECRET.slice()); });

    expect(screen.getTextContent()).toContain(formatRecoveryKeyForDisplay(UNLOCKED_SECRET));
});

it('opens an account-service key only through that service password, never from this Home key', async () => {
    const serviceRequest = vi.fn(async () => new Response('{}'));
    const screen = await renderRecoveryItem({
        recoveryEmail: null,
        source: { kind: 'account_service', request: serviceRequest, address: null },
        testIDPrefix: 'svc-recovery-key',
    });

    await screen.pressByTestIdAsync('svc-recovery-key-reveal');
    // This device holds the Home Account key, which is a different key: it must not be shown.
    expect(screen.getTextContent()).not.toContain(formatRecoveryKeyForDisplay(LOCAL_SECRET));
    expect(modal.show).toHaveBeenCalledTimes(1);
    const unlock = modal.show.mock.calls[0]![0] as { props: {
        email: string | null;
        request: (path: string) => Promise<Response>;
        onUnlocked: (secret: Uint8Array) => Promise<void>;
    } };
    expect(unlock.props.email).toBeNull();
    await unlock.props.request('/v1/auth/email/prelogin');
    expect(serviceRequest).toHaveBeenCalledWith('/v1/auth/email/prelogin', expect.anything(), undefined);

    await React.act(async () => { await unlock.props.onUnlocked(UNLOCKED_SECRET.slice()); });
    expect(screen.getTextContent()).toContain(formatRecoveryKeyForDisplay(UNLOCKED_SECRET));
    await screen.pressByTestIdAsync('svc-recovery-key-reveal');
    expect(screen.getTextContent()).not.toContain(formatRecoveryKeyForDisplay(UNLOCKED_SECRET));
});

it.each(['the Home', 'another machine', 'another machine after the first step'])('asks who answers before the unlock password is used (%s answers)', async (answers) => {
    const serverUrl = 'http://192.0.2.10:3005';
    const home = await homes.addHome({ name: 'Plain Home', serverUrl, serverIdentityId: 'srv_plain_http_home', accountId: 'account-a', credentials });
    installPasswordKdfWorkerBoundary();
    const { envelope } = await preparePasswordCredentialMaterialV1({ password: 'synthetic password', secret: UNLOCKED_SECRET.slice() });
    const takeOver = () => homes.answer(home, '/v1/features', { body: createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'srv_another_machine' } } }) });
    homes.answer(home, '/v1/auth/email/prelogin', { select: () => {
        if (answers === 'another machine after the first step') takeOver();
        return { body: { v: 1, kind: 'e2ee_password_unlock', kdf: envelope.kdf } };
    } });
    homes.answer(home, '/v1/auth/email/unlock', { status: 401, body: { error: 'authentication_failed' } });
    const item = await renderRecoveryItem({ recoveryEmail: 'person@example.test' });
    await item.pressByTestIdAsync('settings-account-recovery-key-reveal');
    const dialog = modal.show.mock.calls[0]![0] as { component: React.ComponentType<object>; props: object };
    const screen = await renderScreen(<dialog.component {...dialog.props} {...{ onClose: vi.fn(), setChrome: vi.fn() }} />);
    if (answers === 'another machine') takeOver();
    await React.act(async () => { screen.findByTestId('recovery-key-unlock-password')!.props.onChangeText('synthetic password'); });
    await screen.pressByTestIdAsync('recovery-key-unlock-submit');

    await vi.waitFor(async () => { await React.act(async () => {}); expect(screen.findHostByTestId('recovery-key-unlock-password-error')).not.toBeNull(); });
    expect(homes.requestsFor('/v1/auth/email/prelogin')).toHaveLength(answers === 'another machine' ? 0 : 1);
    expect(homes.requestsFor('/v1/auth/email/unlock')).toHaveLength(answers === 'the Home' ? 1 : 0);
    expect(screen.getTextContent()).toContain(answers === 'the Home' ? t('settingsAccount.nativePassword.signInFailed')
        : t('errors.homeIdentityMismatch', { home: resolveHomeDisplayAddressForUrl(serverUrl) }));
});

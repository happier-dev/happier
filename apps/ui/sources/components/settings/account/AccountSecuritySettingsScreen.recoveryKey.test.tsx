import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountRecoveryRotationRequestV1Schema, computeAccountRecoveryHistoryDigestV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { NATIVE_AUTH_EMAIL_PRELOGIN_PATH_V1, NATIVE_AUTH_EMAIL_UNLOCK_PATH_V1 } from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';
import { keyChallengeV2Fixture } from '@/dev/testkit/fixtures/authChallengeFixtures';
import { formatRecoveryKey, parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { AccountSecurityGetResponseV1Schema } from '@happier-dev/protocol/auth/accountSecurity';
import { createRootLayoutFeaturesResponse, renderScreen, standardCleanup, createDeferred } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';
import { formatRecoveryKeyForDisplay } from '@/auth/recovery/secretKeyBackup';
import { encodeBase64 } from '@/encryption/base64';
import sodium from '@/encryption/libsodium.lib';
import type { AuthCredentials, LegacyAuthCredentials } from '@/auth/storage/tokenStorage';

const modal = vi.hoisted(() => ({ alert: vi.fn(), confirm: vi.fn<() => Promise<boolean>>(), show: vi.fn((_config: unknown) => 'modal-id') }));
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
const phone = vi.hoisted(() => ({ platform: 'web', authenticate: vi.fn<() => Promise<{ success: boolean }>>() }));
vi.mock('expo-local-authentication', () => ({ authenticateAsync: phone.authenticate }));
vi.mock('@/utils/web/radixCjs', async () => {
    const boundary = (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock();
    const layers = boundary.requireRadixDismissableLayer();
    const focus = boundary.requireRadixFocusScope();
    return { ...boundary, requireRadixDismissableLayer: () => layers, requireRadixFocusScope: () => focus };
});
installSettingsViewCommonModuleMocks({ storage: 'real', router: async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: navigation.push } }).module,
    modal: async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: modal }).module,
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { get OS() { return phone.platform; } },
    }),
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { AccountSecuritySettingsScreen } = await import('./AccountSecuritySettingsScreen');
const { withLocalHomeRecoveryKey } = await import('./useRecoveryKeyDisclosure');
const { RecoveryKeyReminderBanner } = await import('@/components/account/RecoveryKeyReminderBanner');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { resetAccountSecurityProjectionStoreForTests } = await import('./accountSecurityProjectionStore');
const { setActiveServerAndSwitch } = await import('@/sync/domains/server/activeServerSwitch');
const { getCurrentAuth } = await import('@/auth/context/currentAuth');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let restoreExecutor: (() => void) | undefined;
let homeId: string;
let credentials: AuthCredentials;
const serverIdentityId = 'srv_security_recovery_key_test';

beforeEach(async () => {
    installHomeGovernanceBoundaries(homes);
    restoreExecutor = await installRealActionExecutorModuleLoader();
    resetAccountSecurityProjectionStoreForTests(); modal.alert.mockClear(); modal.show.mockClear();
    modal.confirm.mockReset();
    navigation.push.mockClear();
    phone.platform = 'web';
    phone.authenticate.mockReset();
});
afterEach(async () => {
    standardCleanup(); await connection?.dispose(); connection = undefined;
    restoreExecutor?.(); await homes.reset();
});

function projection(mode: 'plain' | 'e2ee' = 'e2ee', email: string | null = 'person@example.test') {
    return AccountSecurityGetResponseV1Schema.parse({ v: 1, encryptionMode: mode, nativeEmail: email,
        password: email ? { status: 'enrolled', revision: 3 } : { status: 'not_enrolled', revision: null } });
}
function accountCredentials(accountId: string, localSecret = false): AuthCredentials {
    const token = createAccountTokenForTests(accountId);
    if (localSecret) return { token, secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
    const pair = sodium.crypto_box_seed_keypair(new Uint8Array(32).fill(7));
    return { token, encryption: { publicKey: encodeBase64(pair.publicKey), machineKey: encodeBase64(pair.privateKey) } };
}
/** The key `accountCredentials` leaves on this device, as its row shows it. */
function displayedLocalKey() { return formatRecoveryKeyForDisplay(encodeBase64(new Uint8Array(32).fill(7), 'base64url')); }
async function prepare(options: Readonly<{ mode?: 'plain' | 'e2ee'; email?: string | null; localSecret?: boolean }> = {}) {
    const mode = options.mode ?? 'e2ee';
    credentials = mode === 'plain' && !options.localSecret
        ? { token: createAccountTokenForTests('account-a') } : accountCredentials('account-a', options.localSecret);
    homeId = await homes.addHome({ name: 'Security Home', serverUrl: 'https://security-recovery-key.example.test', accountId: 'account-a',
        credentials, serverIdentityId, accountEncryptionMode: mode });
    homes.answer(homeId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    homes.answer(homeId, '/v1/account/security', { body: projection(mode, options.email === undefined ? 'person@example.test' : options.email) });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://security-recovery-key.example.test', credentials, serverIdentityId,
        request: homes.request, additionalRequestOrigins: ['https://security-recovery-key-b.example.test'] });
}
async function renderSecurity() {
    return renderScreen(<AuthProvider initialCredentials={credentials}><AccountSecuritySettingsScreen /></AuthProvider>);
}

async function pressRotationReview(screen: Awaited<ReturnType<typeof renderSecurity>>, confirmed: boolean) {
    await import('@/components/approvals/ActionConfirmationReview');
    await screen.pressByTestIdAsync('settings-account-rotate-recovery-key');
    await answerRotationReview(confirmed);
}

async function answerRotationReview(confirmed: boolean) {
    await vi.waitFor(() => expect(modal.show).toHaveBeenCalledOnce());
    const review = modal.show.mock.calls[0]?.[0] as {
        chrome: { testID: string; subtitle?: string };
        props: { onAnswer(confirmed: boolean): void };
    };
    expect(review.chrome.testID).toBe('actions.confirmation-review.modal');
    // The person reads what the replacement ends before they agree to it.
    expect(review.chrome.subtitle).toBe('settingsAccount.rotateRecoveryKeyConsequence');
    await act(async () => review.props.onAnswer(confirmed));
}

it('reads the security projection once through the real mounted reader', async () => {
    await prepare();
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull());
    expect(homes.requestsFor('/v1/account/security')).toHaveLength(1);
});

it('refreshes the mounted Account and Security email and recovery rows with one read for their Home', async () => {
    await prepare();
    const otherHome = await homes.addHome({
        name: 'Other Home', serverUrl: 'https://security-recovery-key-b.example.test', accountId: 'account-a', active: false,
    });
    const { AccountSignInSecuritySection } = await import('./AccountSignInSecuritySection');
    const { Item } = await import('@/components/ui/lists/Item');
    const { useAccountSecurityProjection } = await import('./useAccountSecurityProjection');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    function Overview() {
        const security = useAccountSecurityProjection();
        return <AccountSignInSecuritySection homeName="Security Home" credentials={credentials}
            profile={{ linkedProviders: [] }} applyProfile={() => {}} security={security} />;
    }
    const screen = await renderScreen(<AuthProvider initialCredentials={credentials}>
        <Overview />
        <AccountSecuritySettingsScreen />
    </AuthProvider>);
    const newEmail = 'updated@example.test';
    const path = '/v1/account/security';
    const readHomes = () => homes.requestsFor(path).map(request => request.serverId);
    const shownEmail = () => screen.findAllByType(Item).find(row => row.props.testID === 'settings-account-sign-in-email')?.props.detail;
    await vi.waitFor(() => expect(shownEmail()).toBe('person@example.test'));
    expect(readHomes()).toEqual([homeId]);

    homes.answer(homeId, path, { body: projection('e2ee', newEmail) });
    await act(async () => publishHomeAccountChange(otherHome, ['self'], { changeKinds: ['account'] }));
    expect(readHomes()).toEqual([homeId]);
    await act(async () => publishHomeAccountChange(homeId, ['self'], { source: 'socket', changesCatchUp: true, changeKinds: ['account'] }));
    expect(readHomes()).toEqual([homeId]);
    await act(async () => publishHomeAccountChange(homeId, ['self'], { changeKinds: ['account'] }));

    await vi.waitFor(() => expect(shownEmail()).toBe(newEmail));
    const { SettingRow } = await import('@/components/settings/shell/SettingRow');
    expect(screen.findAllByType(SettingRow).find(row => row.props.testID === 'settings-account-email-password')?.props.subtitle).toContain(newEmail);
    expect(readHomes()).toEqual([homeId, homeId]);
    const { AccountRecoveryKeyItem } = await import('./AccountRecoveryKeyItem');
    expect(screen.findAllByType(AccountRecoveryKeyItem).map(row => row.props.recoveryEmail)).toEqual([newEmail, newEmail]);
    const { SecretValueControls } = await import('@/components/ui/copy/SecretValueDisclosure');
    await act(async () => screen.findAllByType(AccountRecoveryKeyItem)[1]!.findByType(SecretValueControls).props.onToggleReveal());
    expect(modal.show.mock.lastCall?.[0]).toMatchObject({ props: { email: newEmail } });

    // A reply already in flight cannot restore an older email after the next verification.
    const olderReply = createDeferred<void>();
    homes.answer(homeId, path, { body: projection('e2ee', newEmail), respondAfter: olderReply.promise });
    await act(async () => publishHomeAccountChange(homeId, ['self'], { changeKinds: ['account'] }));
    expect(readHomes()).toEqual([homeId, homeId, homeId]);
    const latestEmail = 'latest@example.test';
    homes.answer(homeId, path, { body: projection('e2ee', latestEmail) });
    await act(async () => publishHomeAccountChange(homeId, ['self'], { changeKinds: ['account'] }));
    await vi.waitFor(() => expect(shownEmail()).toBe(latestEmail));
    await act(async () => olderReply.resolve());
    expect(screen.findAllByType(SettingRow).find(row => row.props.testID === 'settings-account-email-password')?.props.subtitle).toContain(latestEmail);
    expect(screen.findAllByType(AccountRecoveryKeyItem).map(row => row.props.recoveryEmail)).toEqual([latestEmail, latestEmail]);
    expect(readHomes()).toEqual([homeId, homeId, homeId, homeId]);
});

it('re-links a predecessor content credential through the exact Home and Account', async () => {
    await prepare();
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-security-relink')).not.toBeNull());
    await screen.pressByTestIdAsync('settings-account-security-relink');
    expect(navigation.push).toHaveBeenCalledWith({ pathname: '/restore/show-qr', params: {
        serverId: serverIdentityId, repairAccountId: 'account-a',
    } });
    expect(homes.requestsFor('/v1/account/security')).toHaveLength(1);
});

it('keeps the re-link action off a device with recovery custody', async () => {
    await prepare({ localSecret: true });
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull());
    expect(screen.findByTestId('settings-account-security-relink')).toBeNull();
});

it('opens existing password enrollment from the passwordless Recovery key row', async () => {
    await prepare({ email: null });
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull());
    await screen.pressByTestIdAsync('settings-account-recovery-key-add-password');
    expect(screen.findByTestId('settings-account-password-enroll-email')).not.toBeNull();
    expect(modal.show).not.toHaveBeenCalled();
});

it.each([false, true])('opens password unlock for an E2EE Account with local recovery key = %s', async (localSecret) => {
    await prepare({ localSecret });
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull());
    await screen.pressByTestIdAsync('settings-account-recovery-key-reveal');
    expect(modal.alert).not.toHaveBeenCalled(); expect(modal.show).toHaveBeenCalledTimes(1);
    expect(modal.show.mock.calls[0]?.[0]).toMatchObject({ props: { email: 'person@example.test' } });
});

it('shows a passwordless local key in its row at the press on a computer', async () => {
    await prepare({ email: null, localSecret: true });
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull());
    await screen.pressByTestIdAsync('settings-account-recovery-key-reveal');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(displayedLocalKey()));
    expect(modal.show).not.toHaveBeenCalled();
    expect(modal.confirm).not.toHaveBeenCalled();
});

// The reminder to save the key opens the page's own dialogs where it stands, with the check the page would ask for.
it.each([null, 'person@example.test'])('opens the key from its reminder without the security page (password email %s)', async (email) => {
    await prepare({ email, localSecret: true });
    homes.answer(homeId, '/v1/features', { body: createRootLayoutFeaturesResponse() });
    await TokenStorage.setRecoveryKeyReminderDismissed(false);
    const screen = await renderScreen(<AuthProvider initialCredentials={credentials}><RecoveryKeyReminderBanner /></AuthProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('recovery-key-reminder')).not.toBeNull());
    await screen.pressByTestIdAsync('recovery-key-reminder');
    await vi.waitFor(() => expect(modal.show).toHaveBeenCalledOnce());
    expect(modal.confirm).not.toHaveBeenCalled();
    expect(modal.show.mock.calls[0]?.[0]).toMatchObject({ props: email ? { email } : { secret: expect.any(String) } });
    expect(navigation.push).not.toHaveBeenCalled();
});

it('leads the reminder to the security page when its facts cannot be read', async () => {
    await prepare({ email: null, localSecret: true });
    homes.answer(homeId, '/v1/features', { body: createRootLayoutFeaturesResponse() });
    homes.answer(homeId, '/v1/account/security', { status: 503, body: { error: 'unavailable' } });
    await TokenStorage.setRecoveryKeyReminderDismissed(false);
    const screen = await renderScreen(<AuthProvider initialCredentials={credentials}><RecoveryKeyReminderBanner /></AuthProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('recovery-key-reminder')).not.toBeNull());
    await screen.pressByTestIdAsync('recovery-key-reminder');
    await vi.waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/settings/account/security'));
    expect(modal.show).not.toHaveBeenCalled();
});

it.each(['base64', 'base64url'] as const)('opens both %s fields of a device-held rotated recovery key', async (encoding) => {
    const secret = new Uint8Array(32).fill(251);
    const locator = new Uint8Array(32).fill(255);
    const stored = {
        token: createAccountTokenForTests('account-a'),
        secret: encodeBase64(secret, encoding),
        recoveryLocator: encodeBase64(locator, encoding),
    } satisfies LegacyAuthCredentials;
    const expected = formatRecoveryKey(secret, locator);
    const backupMatches = vi.fn<(matches: boolean) => void>();

    const opened = await withLocalHomeRecoveryKey(stored, (backup) => { backupMatches(backup === expected); },
        () => true, new AbortController().signal).catch(() => false);

    expect(opened).toBe(true);
    expect(backupMatches).toHaveBeenCalledExactlyOnceWith(true);
});

it.each([false, true])('opens a phone-held passwordless key only after phone unlock success = %s', async (success) => {
    await prepare({ email: null, localSecret: true });
    phone.platform = 'ios';
    const unlock = createDeferred<{ success: boolean }>();
    phone.authenticate.mockReturnValueOnce(unlock.promise);
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull());
    await screen.pressByTestIdAsync('settings-account-recovery-key-reveal');
    expect(modal.show).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(phone.authenticate).toHaveBeenCalledOnce());
    expect(modal.confirm).not.toHaveBeenCalled();
    await act(async () => { unlock.resolve({ success }); });
    expect(screen.getTextContent().includes(displayedLocalKey())).toBe(success);
    expect(modal.show).not.toHaveBeenCalled();
    expect(homes.requestsFor('/v1/account/security')).toHaveLength(1);
});

it('keeps a password option for a Home with a phone-held key', async () => {
    await prepare({ localSecret: true });
    phone.platform = 'android';
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull());
    await screen.pressByTestIdAsync('settings-account-recovery-key-reveal');
    expect(modal.show.mock.calls[0]?.[0]).toMatchObject({
        props: { email: 'person@example.test', unlockWithPhone: expect.any(Function) },
    });
    expect(phone.authenticate).not.toHaveBeenCalled();
});

it('marks a plain Account recovery key as not applicable', async () => {
    await prepare({ mode: 'plain' });
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key-not-applicable')).not.toBeNull());
    expect(screen.findByTestId('settings-account-recovery-key')).toBeNull();
});

// The key made on this device signs its person back in to a plain Home too, and no password wraps it.
it('shows the key this device holds for a plain Account without asking for the Home password', async () => {
    await prepare({ mode: 'plain', localSecret: true });
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull());
    expect(screen.findByTestId('settings-account-rotate-recovery-key')).toBeNull();
    await screen.pressByTestIdAsync('settings-account-recovery-key-reveal');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(displayedLocalKey()));
    expect(modal.show).not.toHaveBeenCalled();
});

it('reports unavailable recovery facts when their initial HTTP read fails', async () => {
    await prepare(); homes.answer(homeId, '/v1/account/security', { status: 503, body: { error: 'unavailable' } });
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key-unavailable')).not.toBeNull());
    expect(screen.findByTestId('settings-account-recovery-key')).toBeNull();
    expect(screen.findByTestId('settings-account-recovery-key-not-applicable')).toBeNull();
});

it('preserves a known E2EE recovery action when its next HTTP read fails', async () => {
    await prepare();
    const first = await renderSecurity();
    await vi.waitFor(() => expect(first.findByTestId('settings-account-recovery-key')).not.toBeNull());
    await first.unmount(); homes.answer(homeId, '/v1/account/security', { status: 503, body: { error: 'unavailable' } });
    // Reopening reuses the answer until the Home says the Account's security changed.
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    publishHomeAccountChange(homeId, ['self'], { changeKinds: ['account'] });
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(homes.requestsFor('/v1/account/security')).toHaveLength(2));
    expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull();
});

it('says on the Account and Security pages that changed facts could not be read again, until a retry succeeds', async () => {
    await prepare();
    const path = '/v1/account/security';
    const { AccountSignInSecuritySection } = await import('./AccountSignInSecuritySection');
    const { useAccountSecurityProjectionReader } = await import('./useAccountSecurityProjection');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { ItemLoadStateRows } = await import('@/components/ui/lists/ItemLoadStateRows');
    function Overview() {
        const { state, retry } = useAccountSecurityProjectionReader();
        return <AccountSignInSecuritySection homeName="Security Home" credentials={credentials}
            profile={{ linkedProviders: [] }} applyProfile={() => {}} security={state} onRetrySecurity={retry} />;
    }
    const screen = await renderScreen(<AuthProvider initialCredentials={credentials}>
        <Overview />
        <AccountSecuritySettingsScreen />
    </AuthProvider>);
    const notices = () => screen.findAllByType(ItemLoadStateRows).filter(row => row.props.testID === 'settings-account-security-unavailable');
    const shownEmails = (email: string) => screen.getTextContent().includes(email);
    await vi.waitFor(() => expect(shownEmails('person@example.test')).toBe(true));
    expect(notices()).toHaveLength(0);

    const refusal = createDeferred<void>();
    homes.answer(homeId, path, { status: 503, body: { error: 'unavailable' }, respondAfter: refusal.promise });
    await act(async () => publishHomeAccountChange(homeId, ['self'], { changeKinds: ['account'] }));
    await vi.waitFor(() => expect(homes.requestsFor(path)).toHaveLength(2));
    expect(notices()).toHaveLength(0);
    await act(async () => refusal.resolve());
    await vi.waitFor(() => expect(notices()).toHaveLength(2));
    expect(shownEmails('person@example.test')).toBe(true);

    // A retry that fails too keeps both the values and the notice.
    await act(async () => { await notices()[1]!.props.state.onRetry(); });
    expect(notices()).toHaveLength(2);
    expect(shownEmails('person@example.test')).toBe(true);

    homes.answer(homeId, path, { body: projection('e2ee', 'updated@example.test') });
    await act(async () => { await notices()[1]!.props.state.onRetry(); });
    await vi.waitFor(() => expect(notices()).toHaveLength(0));
    expect(shownEmails('updated@example.test')).toBe(true);
    expect(shownEmails('person@example.test')).toBe(false);
});

it('asks for a password added elsewhere before showing the key a computer holds', async () => {
    await prepare({ email: null, localSecret: true });
    const path = '/v1/account/security';
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull());
    homes.answer(homeId, path, { status: 503, body: { error: 'unavailable' } });
    await act(async () => publishHomeAccountChange(homeId, ['self'], { changeKinds: ['account'] }));
    await vi.waitFor(() => expect(homes.requestsFor(path)).toHaveLength(2));

    await screen.pressByTestIdAsync('settings-account-recovery-key-reveal');
    await vi.waitFor(() => expect(modal.alert).toHaveBeenCalledWith(
        'settingsAccount.secretKey', 'settingsAccount.nativePassword.securityFactUnavailable'));
    expect(screen.getTextContent()).not.toContain(displayedLocalKey());

    homes.answer(homeId, path, { body: projection() });
    await screen.pressByTestIdAsync('settings-account-recovery-key-reveal');
    await vi.waitFor(() => expect(modal.show.mock.lastCall?.[0]).toMatchObject({ props: { email: 'person@example.test' } }));
    expect(screen.getTextContent()).not.toContain(displayedLocalKey());
});

it('holds a busy recovery-key placeholder while its real HTTP projection is pending', async () => {
    await prepare(); const pending = createDeferred<void>();
    homes.answer(homeId, '/v1/account/security', { body: projection(), respondAfter: pending.promise });
    try {
        const screen = await renderSecurity();
        await vi.waitFor(() => expect(homes.requestsFor('/v1/account/security')).toHaveLength(1));
        expect(screen.findHostByTestId('settings-account-recovery-key-loading')?.props.accessibilityState).toEqual({ busy: true });
        expect(screen.findByTestId('settings-account-recovery-key')).toBeNull();
        pending.resolve(); await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull());
    } finally { pending.resolve(); }
});

it.each(['account', 'home'] as const)('withdraws the previous recovery action while a new %s projection resolves', async change => {
    await prepare(); const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull());
    const pending = createDeferred<void>();
    const nextCredentials = accountCredentials('account-b');
    const nextHome = change === 'account' ? homeId : await homes.addHome({ name: 'Other Security Home',
        serverUrl: 'https://security-recovery-key-b.example.test', accountId: 'account-b', credentials: nextCredentials,
        accountEncryptionMode: 'e2ee', active: false });
    homes.answer(nextHome, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(nextCredentials) });
    homes.answer(nextHome, '/v1/account/security', { body: projection(), respondAfter: pending.promise });
    try {
        await act(async () => {
            if (change === 'account') await homes.switchAccount(homeId, 'account-b', nextCredentials);
            else await setActiveServerAndSwitch({ serverId: nextHome, refreshAuth: async () => { await getCurrentAuth()?.refreshFromActiveServer(); } });
        });
        await vi.waitFor(() => expect(getCurrentAuth()?.credentials?.token).toBe(createAccountTokenForTests('account-b')));
        await vi.waitFor(() => expect(homes.requestsFor('/v1/account/security')).toHaveLength(2));
        expect(screen.findByTestId('settings-account-recovery-key')).toBeNull();
        expect(screen.findByTestId('settings-account-recovery-key-loading')).not.toBeNull();
        expect(screen.findByTestId('settings-account-recovery-key-unavailable')).toBeNull();
        pending.resolve(); await vi.waitFor(() => expect(screen.findByTestId('settings-account-recovery-key')).not.toBeNull());
    } finally { pending.resolve(); }
});

it('offers rotation only after admitted projection and waits for explicit opt-in before preparing a candidate', async () => {
    await prepare({ localSecret: true });
    const rotationPath = '/v1/account/encryption/recovery/rotation';
    homes.answer(homeId, '/v1/account/security', { body: { ...projection(), recoveryKeyRotation: 'available' } });
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(homes.requestsFor('/v1/account/security')).toHaveLength(1));
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-rotate-recovery-key')).not.toBeNull());
    expect(homes.requestsFor(rotationPath)).toHaveLength(0);
    expect(modal.show).not.toHaveBeenCalled();
    await pressRotationReview(screen, false);
    expect(homes.requestsFor(rotationPath)).toHaveLength(0);
    expect(modal.show).toHaveBeenCalledOnce();
    expect(modal.confirm).not.toHaveBeenCalled();
});

it('settles closing the rotation password prompt and allows immediate retry', async () => {
    await prepare();
    homes.answer(homeId, '/v1/account/security', { body: { ...projection(), recoveryKeyRotation: 'available' } });
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-rotate-recovery-key')).not.toBeNull());
    const { createAccountSecurityActionClient } = await import('./accountSecurityActionClient');
    const { closeCustomModal } = await import('@/dev/testkit/harness/closeCustomModal');
    await import('@/components/approvals/ActionConfirmationReview');
    const target = { serverId: homeId, accountId: 'account-a' };
    const client = createAccountSecurityActionClient();
    for (let attempt = 0; attempt < 2; attempt += 1) {
        modal.show.mockClear();
        const action = client.rotateRecoveryKey(target);
        let result: Awaited<typeof action> | undefined;
        void action.then(value => { result = value; }, () => {});
        await answerRotationReview(true);
        await vi.waitFor(() => expect(modal.show).toHaveBeenCalledTimes(2));
        const config = modal.show.mock.calls[1]?.[0] as Parameters<typeof closeCustomModal>[0];
        try {
            await closeCustomModal(config);
            await vi.waitFor(() => expect(result).toEqual({ status: 'cancelled' }));
        } finally {
            config.onHostUnmount?.();
            await action;
        }
    }
    expect(homes.requestsFor('/v1/account/encryption/recovery/rotation')).toHaveLength(0);
});

it.each([
    { reply: 'cancelled' },
    { reply: 'closed' },
    { reply: 'confirmed' },
    { reply: 'confirmed after password unlock' },
    { reply: 'confirmed while the old key still counts' },
    { reply: 'lost' },
    { reply: 'stale' },
])('settles recovery key replacement with a $reply outcome', async ({ reply }) => {
    const requiresPassword = reply === 'confirmed after password unlock';
    const email = requiresPassword ? 'person@example.test' : null;
    await prepare({ email, localSecret: !requiresPassword });
    const path = '/v1/account/encryption/recovery/rotation';
    const oldSecret = new Uint8Array(32).fill(7);
    const locator = deriveAccountSigningPublicKey(oldSecret);
    const oldRoot = deriveAccountContentRootV2(oldSecret);
    const oldRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(oldRoot));
    const prepared = {
        status: 'ready', homeId: serverIdentityId, accountId: 'account-a', locator: encodeBase64(locator, 'base64url'),
        mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(oldSecret)), 'base64url'),
        xWingDraft11Pk: encodeBase64(oldRecipient.publicKey, 'base64url'), passwordRevision: requiresPassword ? 3 : null, historyCapsule: null,
        bindingDigest: computeAccountRecoveryHistoryDigestV1(oldRoot),
    };
    homes.answer(homeId, '/v1/account/security', { body: { ...projection('e2ee', email), recoveryKeyRotation: 'available' } });
    const password = 'rotation test password';
    if (requiresPassword) {
        const { installPasswordKdfWorkerBoundary } = await import('@/dev/testkit/mocks/passwordKdfWorker');
        const { preparePasswordCredentialMaterialV1 } = await import('@/auth/password/preparePasswordCredential');
        installPasswordKdfWorkerBoundary();
        const credential = await preparePasswordCredentialMaterialV1({ password, secret: oldSecret });
        homes.answer(homeId, `POST ${NATIVE_AUTH_EMAIL_PRELOGIN_PATH_V1}`, {
            body: { v: 1, kind: 'e2ee_password_unlock', kdf: credential.envelope.kdf },
        });
        homes.answer(homeId, `POST ${NATIVE_AUTH_EMAIL_UNLOCK_PATH_V1}`, {
            body: { envelope: credential.envelope, expectedAccountId: 'account-a',
                challenge: keyChallengeV2Fixture({ audience: { origin: 'https://security-recovery-key.example.test', serverIdentityId } }) },
        });
    }
    let challengeExpiresAt = 0;
    homes.answer(homeId, `POST ${path}`, { select: input => {
        const request = AccountRecoveryRotationRequestV1Schema.parse(input);
        switch (request.operation) {
            case 'read': return { body: prepared };
            case 'challenge':
                challengeExpiresAt = Date.now() + 60_000;
                return { body: { status: 'challenge', challenge: {
                    challengeId: 'rotation_saved_key_challenge', nonce: 'bm9uY2U',
                    audience: { origin: 'https://security-recovery-key.example.test', serverIdentityId },
                    issuedAt: new Date(Date.now()).toISOString(), expiresAt: new Date(challengeExpiresAt).toISOString(),
                } } };
            case 'commit':
                if (Date.now() >= challengeExpiresAt) return { status: 409, body: { error: 'stale_binding' } };
                if (reply === 'lost') return { dispatchThenFail: true };
                if (reply === 'stale') return { status: 409, body: { error: 'stale_binding' } };
                return { body: { status: 'rotated', ...(reply === 'confirmed while the old key still counts'
                    ? { brokerSignerChange: { status: 'undelivered' } } : {}) } };
        }
    } });
    const screen = await renderSecurity();
    await vi.waitFor(() => expect(screen.findByTestId('settings-account-rotate-recovery-key')).not.toBeNull());
    if (reply === 'cancelled' || reply === 'closed') {
        const { createAccountSecurityActionClient } = await import('./accountSecurityActionClient');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverProfiles');
        const { CustomModal } = await import('@/modal/components/CustomModal');
        await import('@/components/approvals/ActionConfirmationReview');
        const action = createAccountSecurityActionClient().rotateRecoveryKey({
            serverId: getActiveServerSnapshot().serverId, accountId: 'account-a',
        });
        let result: Awaited<typeof action> | undefined;
        void action.then(value => { result = value; }, () => {});
        await answerRotationReview(true);
        await vi.waitFor(() => expect(modal.show).toHaveBeenCalledTimes(2));
        const config = modal.show.mock.calls[1]?.[0] as Omit<React.ComponentProps<typeof CustomModal>['config'], 'type' | 'id'>;
        try {
            const dialog = await renderScreen(<CustomModal
                config={{ ...config, type: 'custom', id: 'rotation-backup' }}
                onClose={vi.fn()}
                visible
            />);
            const button = reply === 'cancelled' ? 'recovery-key-later' : 'secret-key-backup-close';
            await dialog.pressByTestIdAsync(button);
            expect(homes.requestsFor(path).map(request => AccountRecoveryRotationRequestV1Schema.parse(request.input).operation))
                .toEqual(['read']);
            await vi.waitFor(() => expect(result).toEqual({ status: 'cancelled' }));
            if (reply === 'cancelled') {
                const secondary = dialog.findHostByTestId(button);
                expect(secondary).not.toBeNull();
                if (secondary) expect(dialog.getTextContent(secondary)).toBe('common.cancel');
            }
        } finally {
            config.onHostUnmount?.();
            await action;
        }
        return;
    }
    await pressRotationReview(screen, true);
    await vi.waitFor(() => expect(modal.show).toHaveBeenCalledTimes(2));
    if (requiresPassword) {
        const { CustomModal } = await import('@/modal/components/CustomModal');
        const config = modal.show.mock.calls[1]?.[0] as Omit<React.ComponentProps<typeof CustomModal>['config'], 'type' | 'id'>;
        const close = vi.fn();
        const unlock = await renderScreen(<CustomModal config={{ ...config, type: 'custom', id: 'rotation-unlock' }} visible onClose={close} />);
        try {
            await act(async () => unlock.findByTestId('recovery-key-unlock-password')?.props.onChangeText(password));
            await unlock.pressByTestIdAsync('recovery-key-unlock-submit');
            await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
            expect(modal.show).toHaveBeenCalledTimes(3);
        } finally {
            await unlock.unmount();
            config.onHostUnmount?.();
            vi.unstubAllGlobals();
        }
    }
    let signedInAtNotice: boolean | undefined;
    modal.alert.mockImplementation((title: string) => {
        if (title === 'standingPermissions.keyReplacedTitle') signedInAtNotice = Boolean(getCurrentAuth()?.credentials);
    });
    const backup = modal.show.mock.lastCall?.[0] as { props: { secret: string; onSaved(): Promise<void> } };
    const parsed = parseRecoveryKey(backup.props.secret);
    expect(parsed).toMatchObject({ ok: true, locator });
    if (!parsed.ok) throw new Error('Expected the new tagged backup');
    expect(parsed.bytes).not.toEqual(oldSecret);
    const priorCredentials = getCurrentAuth()?.credentials;
    const now = Date.now;
    const clock = reply.startsWith('confirmed') ? vi.spyOn(Date, 'now').mockImplementation(() => now() + 10 * 60_000) : null;
    try {
        await act(async () => await backup.props.onSaved());
        await act(async () => await backup.props.onSaved());
    } finally {
        clock?.mockRestore();
    }
    const requests = homes.requestsFor(path).map(request => AccountRecoveryRotationRequestV1Schema.parse(request.input));
    expect(requests.map(request => request.operation)).toEqual(['read', 'challenge', 'commit']);
    const commit = requests.find(request => request.operation === 'commit');
    expect(commit?.binding.mlDsa65Pk).toBe(encodeBase64(
        await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(parsed.bytes)), 'base64url'));
    if (reply === 'stale') {
        await vi.waitFor(() => expect(modal.alert).toHaveBeenCalledWith('common.error', 'settingsAccount.rotateRecoveryKeyBackupStale'));
        expect(getCurrentAuth()?.credentials).toEqual(priorCredentials);
    } else if (reply === 'lost') {
        await vi.waitFor(() => expect(modal.alert).toHaveBeenCalled());
        expect(getCurrentAuth()?.credentials).toEqual(priorCredentials);
    } else {
        await vi.waitFor(() => expect(Boolean(getCurrentAuth()?.credentials)).toBe(false));
        // What is left to do stands there before the person is signed out.
        expect(signedInAtNotice).toBe(reply === 'confirmed while the old key still counts' ? true : undefined);
        if (signedInAtNotice) expect(modal.alert).toHaveBeenCalledWith('standingPermissions.keyReplacedTitle',
            'standingPermissions.undelivered\n\nstandingPermissions.signInFirst');
    }
});

it.each([false, true])('asks before a new recovery key gives up what the private service keeps (go on = %s)', async goOn => {
    await prepare({ email: null, localSecret: true });
    const path = '/v1/account/encryption/recovery/rotation';
    const secret = new Uint8Array(32).fill(7);
    const root = deriveAccountContentRootV2(secret);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(root));
    const origin = 'https://security-recovery-key.example.test';
    const appConfig = await import('@/sync/runtime/appConfig');
    const config = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: { v: 1, homeId: serverIdentityId, homeOrigin: origin,
        brokerId: 'private-service', wrappingKey: { keyId: 'key', publicKey: encodeBase64(recipient.publicKey, 'base64url') },
        callbackUrl: 'https://service.test/v1/broker/oauth/callback', appCallbackUrl: 'https://app.test/oauth/connected-account/callback', proofLifetimeMs: 55_000 } });
    homes.answer(homeId, '/v1/account/security', { body: { ...projection('e2ee', null), recoveryKeyRotation: 'available' } });
    homes.answer(homeId, `POST ${path}`, { body: { status: 'ready', homeId: serverIdentityId, accountId: 'account-a',
        locator: encodeBase64(deriveAccountSigningPublicKey(secret), 'base64url'),
        mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret)), 'base64url'),
        xWingDraft11Pk: encodeBase64(recipient.publicKey, 'base64url'), passwordRevision: null, historyCapsule: null,
        bindingDigest: computeAccountRecoveryHistoryDigestV1(root) } });
    modal.confirm.mockResolvedValue(goOn);
    try {
        const screen = await renderSecurity();
        await vi.waitFor(() => expect(screen.findByTestId('settings-account-rotate-recovery-key')).not.toBeNull());
        await pressRotationReview(screen, true);
        await vi.waitFor(() => expect(modal.confirm).toHaveBeenCalledWith('standingPermissions.rotateUnreachableTitle',
            'standingPermissions.rotateUnreachableBody', expect.objectContaining({ confirmText: 'standingPermissions.continueAnyway' })));
        // Going on shows the new key to save; stopping ends quietly with nothing changed.
        if (goOn) {
            await vi.waitFor(() => expect(modal.show).toHaveBeenCalledTimes(2));
            (modal.show.mock.lastCall?.[0] as { onHostUnmount?(): void }).onHostUnmount?.();
        } else {
            await act(async () => {});
            expect(modal.show).toHaveBeenCalledOnce();
        }
        expect(modal.alert).not.toHaveBeenCalled();
        expect(homes.requestsFor(path).map(request => AccountRecoveryRotationRequestV1Schema.parse(request.input).operation)).toEqual(['read']);
    } finally { config.mockRestore(); }
});

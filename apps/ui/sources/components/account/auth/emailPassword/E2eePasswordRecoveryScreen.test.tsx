import * as React from 'react';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountSecurityGetResponseV1Schema, PasswordMutationPreparationRequestV1Schema, PasswordMutationPreparationResponseV1Schema, AccountPasswordChangeRequestV1Schema, AccountPasswordMutationResponseV1Schema } from '@happier-dev/protocol/auth/accountSecurity';
import { E2eeAccountPasswordCredentialV1Schema, encodePasswordCredentialFieldV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { PROTECTED_DESTINATION_PARAM } from '@/auth/routing/authRouting';
import { WizardAuthReturnRouteContext } from '@/components/onboarding/state/wizardResume';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { KeyChallengeV2AuthRequestSchema } from '@happier-dev/protocol/auth/keyChallenge';
import { createPasswordCredentialMutationDigestV1, createPasswordCredentialTargetDigestV1, PasswordMutationChallengeV1Schema } from '@happier-dev/protocol/auth/passwordMutationChallenge';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { keyChallengeV2Fixture } from '@/dev/testkit/fixtures/authChallengeFixtures';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { installTokenStorageTestIsolation } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
installTokenStorageTestIsolation('e2ee-password-recovery', { preserveGenerations: true });
const router = vi.hoisted(() => ({ replace: vi.fn(), back: vi.fn(), canGoBack: vi.fn(() => true) }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// A browser lets only an HTTP page reach the plain HTTP Home of these cases.
const browser = await installBrowserRuntimeForTests({ url: 'http://device.example.test' });
afterAll(() => browser.restore());
await initializeAuthRouteRuntimeForTests();
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { E2eePasswordRecoveryScreen } = await import('./E2eePasswordRecoveryScreen');
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const HOME_A_URL = 'https://home-a.example.test';
const HOME_B_URL = 'https://home-b.example.test';
const HOME_C_URL = 'http://192.168.2.10:3005';
const HOME_D_URL = 'https://home-d.tail1234.ts.net';
const HOME_URLS = { a: HOME_A_URL, b: HOME_B_URL, c: HOME_C_URL, d: HOME_D_URL };
type HomeKey = keyof typeof HOME_URLS;
const SECURITY = '/v1/account/security';
const PREPARE = '/v1/auth/password/mutation/challenge';
const CHANGE = '/v1/account/password/change';
const PASSWORD = 'a genuinely long replacement password';
const secret = new Uint8Array(32).fill(9);
const key = encodeBase64(secret, 'base64url');
const token = createAccountTokenForTests('account-1');
let homeAProfileId = '';
let homeBProfileId = '';
let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
let local: ReturnType<typeof installLocalStorageMock>;
let blockFocus = false;
let restorePortal: (() => void) | null = null;

function challenge(home: HomeKey, origin: string | null = HOME_URLS[home]) {
    return keyChallengeV2Fixture({ challengeId: `challenge-${home}`,
        audience: { origin, serverIdentityId: `srv_home_${home}` },
    });
}
function answerSecurity(serverId: string, mode: 'plain' | 'e2ee' = 'e2ee') {
    homes.answer(serverId, SECURITY, { body: AccountSecurityGetResponseV1Schema.parse({ v: 1, encryptionMode: mode, nativeEmail: 'person@example.test', password: { status: 'enrolled', revision: 7 } }) });
}
function answerPreparation(serverId: string, home: HomeKey, respondAfter?: Promise<void>, proofSuite?: 'ml-dsa-65', origin?: string | null) {
    homes.answer(serverId, PREPARE, { select: input => {
        const request = PasswordMutationPreparationRequestV1Schema.parse(input);
        if (!('newE2eePassword' in request)) throw new Error('Expected E2EE password material');
        const targetCredential = E2eeAccountPasswordCredentialV1Schema.parse({ v: 1, kind: 'e2ee_password_envelope', envelope: request.newE2eePassword.envelope,
            authVerifier: { v: 1, hash: { v: 1, algorithm: 'scrypt', parameters: { n: 2 ** 14, r: 8, p: 5, keyLength: 32 },
                salt: encodePasswordCredentialFieldV1(new Uint8Array(16).fill(6)), digest: encodePasswordCredentialFieldV1(new Uint8Array(32).fill(7)) } },
        });
        const mutation = { v: 1 as const, action: request.action, accountId: 'account-1', expectedCredentialRevision: request.expectedCredentialRevision,
            normalizedNativeEmail: request.normalizedNativeEmail, newCredentialDigest: createPasswordCredentialTargetDigestV1(targetCredential) };
        return { respondAfter, body: PasswordMutationPreparationResponseV1Schema.parse({ targetCredential, ...(proofSuite ? { proofSuite } : {}), challenge: PasswordMutationChallengeV1Schema.parse({
            ...challenge(home, origin), v: 1, expectedAccountId: 'account-1', operationKind: 'password_credential_mutation_v1', operationDigest: createPasswordCredentialMutationDigestV1(mutation),
        }) }) };
    } });
}
function answerHome(id: string, home: HomeKey, origin?: string | null) {
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        serverIdentity: { serverIdentityId: `srv_home_${home}` }, auth: { keyChallenge: { v2: true } },
    } });
    homes.answer(id, '/v1/features', { body: features });
    homes.answer(id, '/v1/features/authenticated', { body: features });
    homes.answer(id, '/v1/auth/challenge', { body: challenge(home, origin) });
    homes.answer(id, '/v1/auth', { body: { token } });
    answerSecurity(id); answerPreparation(id, home, undefined, undefined, origin);
    homes.answer(id, CHANGE, { body: AccountPasswordMutationResponseV1Schema.parse({ v: 1, status: 'updated' }) });
    homes.answer(id, '/v1/account/encryption/currentness', { body: createLegacyAccountEncryptionCurrentnessFixture({ secret }) });
}
function root(home: HomeKey, returnTo?: string) {
    return <AuthProvider initialCredentials={null}>
        <WizardAuthReturnRouteContext.Provider value={returnTo ? { returnTo } : null}>
            <E2eePasswordRecoveryScreen homeTarget={`srv_home_${home}`} />
        </WizardAuthReturnRouteContext.Provider>
    </AuthProvider>;
}
async function mount(home: HomeKey = 'a', returnTo?: string) {
    screen = await renderScreen(root(home, returnTo));
    await waitForHomeGovernance(() => expect(screen?.findByTestId('restore-manual-secret-input')).not.toBeNull());
}
async function proveKey(backup = key) {
    await act(async () => { screen!.findByTestId('restore-manual-secret-input')!.props.onChangeText(backup); });
    await screen!.pressByTestIdAsync('restore-manual-submit');
}
async function primary(label = t('settingsAccount.nativePassword.setNewPassword')) {
    await waitForHomeGovernance(() => expect(screen!.findAllByType(RoundButton).some(node => node.props.title === label), screen!.getTextContent()).toBe(true));
    const button = screen!.findAllByType(RoundButton).find(node => node.props.title === label);
    expect(button).toBeDefined();
    await act(async () => { await button!.props.action(); });
}
async function replacePassword(wait = true) {
    await waitForHomeGovernance(() => expect(screen?.findByTestId('e2ee-password-recovery-password')).not.toBeNull());
    await act(async () => {
        screen!.findByTestId('e2ee-password-recovery-password')!.props.onChangeText(PASSWORD);
        screen!.findByTestId('e2ee-password-recovery-confirm')!.props.onChangeText(PASSWORD);
    });
    await primary();
    if (wait) await waitForHomeGovernance(() => expect(homes.requestsFor(CHANGE)).toHaveLength(1));
}
async function recoverOnHomeB() { await mount('b'); await proveKey(); await replacePassword(); }
beforeEach(async () => {
    restorePortal = installReactDomPortalBoundaryForTests().restore;
    browser.activate();
    local = installLocalStorageMock();
    blockFocus = false;
    local.setItemMock.mockImplementation((name, value) => {
        const previous = local.store.get(name);
        if (blockFocus && name.includes('server-profiles') && previous
            && JSON.parse(value).activeServerId !== JSON.parse(previous).activeServerId) throw new Error('Device storage unavailable');
        local.store.set(name, value);
    });
    await homes.reset();
    homeAProfileId = await homes.addHome({ name: 'Home A', serverUrl: HOME_A_URL, serverIdentityId: 'srv_home_a', accountId: 'account-1', credentials: { token, secret: key }, accountEncryptionMode: 'e2ee' });
    homeBProfileId = await homes.addHome({ name: 'Home B', serverUrl: HOME_B_URL, serverIdentityId: 'srv_home_b', accountId: 'account-1', credentials: { token, secret: key }, accountEncryptionMode: 'e2ee', active: false });
    // Both Accounts exist on their Homes while this device holds neither credential.
    await TokenStorage.removeCredentialsForServerUrl(HOME_A_URL, { serverId: homeAProfileId });
    await TokenStorage.removeCredentialsForServerUrl(HOME_B_URL, { serverId: homeBProfileId });
    for (const [id, home] of [[homeAProfileId, 'a'], [homeBProfileId, 'b']] as const) answerHome(id, home);
    resetServerFeaturesClientForTests();
    installPasswordKdfWorkerBoundary();
    router.replace.mockClear(); router.back.mockClear(); router.canGoBack.mockReturnValue(true);
});
afterEach(async () => {
    blockFocus = false;
    await screen?.unmount(); screen = null;
    await homes.reset(); local.restore();
    await standardCleanup();
    restorePortal?.(); restorePortal = null; vi.unstubAllGlobals();
});
it('can leave recovery before proving a key without authenticating or mutating anything', async () => {
    await mount(); await screen!.pressByTestIdAsync('unauth-shell-back-chevron');
    expect(router.back).toHaveBeenCalledOnce(); expect(homes.requestsFor('/v1/auth')).toHaveLength(0);
    expect(homes.requestsFor(PREPARE)).toHaveLength(0); expect(homes.requestsFor(CHANGE)).toHaveLength(0);
});
it('returns to sign-in from a direct recovery link without an in-app back entry', async () => {
    router.canGoBack.mockReturnValue(false);
    const activeHome = getActiveServerSnapshot().serverId;
    await mount('b');
    await screen!.pressByTestIdAsync('unauth-shell-back-chevron');
    expect(router.replace).toHaveBeenCalledWith('/');
    expect(router.back).not.toHaveBeenCalled();
    expect(getActiveServerSnapshot().serverId).toBe(activeHome);
    expect(homes.requestsFor('/v1/auth')).toHaveLength(0);
});
it('names the Home being recovered by its label, not its raw address', async () => {
    await mount(); expect(screen!.findHostByTestId('e2ee-password-recovery-home')?.props.accessibilityLabel).toBe('Home A');
    expect(screen!.findAll(node => node.props.children === HOME_A_URL)).toHaveLength(0);
});
it('replaces the E2EE password through one existing-Account key proof before persisting exact-Home credentials', async () => {
    await mount(); await proveKey();
    await waitForHomeGovernance(() => expect(homes.requestsFor('/v1/auth'), screen!.getTextContent()).toHaveLength(1));
    expect(KeyChallengeV2AuthRequestSchema.parse(homes.requestsFor('/v1/auth')[0]?.input)).toMatchObject({ challengeId: 'challenge-a', requireExistingAccount: true });
    expect(await TokenStorage.getCredentialsForServerUrl(HOME_A_URL, { serverId: homeAProfileId })).toBeNull();
    await replacePassword();
    expect(PasswordMutationPreparationRequestV1Schema.parse(homes.requestsFor(PREPARE)[0]?.input)).toMatchObject({ action: 'recover', expectedCredentialRevision: 7, normalizedNativeEmail: 'person@example.test' });
    expect(AccountPasswordChangeRequestV1Schema.parse(homes.requestsFor(CHANGE)[0]?.input)).toMatchObject({ kind: 'e2ee', action: 'recover', expectedCredentialRevision: 7 });
    await waitForHomeGovernance(async () => expect(await TokenStorage.getCredentialsForServerUrl(HOME_A_URL, { serverId: homeAProfileId })).toEqual({ token, secret: key, encryptionOffAtMs: expect.any(Number) }));
    expect(homes.requestsFor(CHANGE)).toHaveLength(1); await waitForHomeGovernance(() => expect(router.replace).toHaveBeenCalledWith('/'));
});
it('reads the committed credential revision after losing the replacement response', async () => {
    await mount();
    await proveKey();
    homes.answer(homeAProfileId, CHANGE, { select: input => {
        const { expectedCredentialRevision } = AccountPasswordChangeRequestV1Schema.parse(input);
        homes.answer(homeAProfileId, SECURITY, { body: AccountSecurityGetResponseV1Schema.parse({
            v: 1, encryptionMode: 'e2ee', nativeEmail: 'person@example.test',
            password: { status: 'enrolled', revision: expectedCredentialRevision + 1 },
        }) });
        return { dispatchThenFail: true };
    } });
    await replacePassword();
    await waitForHomeGovernance(() => expect(screen!.findByTestId('e2ee-password-recovery-error')).not.toBeNull());
    expect(homes.requestsFor(SECURITY)).toHaveLength(2);
    expect(homes.requestsFor(PREPARE)).toHaveLength(1);
    expect(router.replace).not.toHaveBeenCalled();

    homes.answer(homeAProfileId, CHANGE, { body: AccountPasswordMutationResponseV1Schema.parse({ v: 1, status: 'updated' }) });
    await primary();
    await waitForHomeGovernance(() => expect(router.replace).toHaveBeenCalledWith('/'));
    expect(homes.requestsFor(CHANGE).map(request =>
        AccountPasswordChangeRequestV1Schema.parse(request.input).expectedCredentialRevision)).toEqual([7, 8]);
});

it('returns to key proof when the Home cannot reconcile the reset', async () => {
    await mount();
    await proveKey();
    homes.answer(homeAProfileId, CHANGE, { select: () => {
        homes.answer(homeAProfileId, SECURITY, { dispatchThenFail: true });
        return { dispatchThenFail: true };
    } });
    await replacePassword();
    await waitForHomeGovernance(() => expect(screen!.findByTestId('restore-manual-secret-input')).not.toBeNull());
    expect(screen!.getTextContent()).toContain(t('settingsAccount.nativePassword.recoveryUnconfirmed'));
    expect(screen!.findByTestId('e2ee-password-recovery-password')).toBeNull();
    expect(homes.requestsFor(SECURITY)).toHaveLength(2);
    expect(homes.requestsFor(CHANGE)).toHaveLength(1);
});

it('replaces a password using the current tagged backup and original Account locator', async () => {
    const rotated = await createRotatedRecoveryAccountFixture({ homeId: 'srv_home_a', accountId: 'account-1',
        previousSecret: new Uint8Array(32).fill(10), currentSecret: secret });
    const { locator, recoveryLocator: encodedLocator } = rotated;
    homes.answer(homeAProfileId, ACCOUNT_RECOVERY_HISTORY_PATH_V1, { body: rotated.historyResponse });
    homes.answer(homeAProfileId, '/v1/account/encryption/currentness', { body: rotated.currentness });
    answerPreparation(homeAProfileId, 'a', undefined, 'ml-dsa-65');
    await mount();
    await proveKey(formatRecoveryKey(secret, locator));
    await waitForHomeGovernance(() => expect(homes.requestsFor('/v1/auth'), screen!.getTextContent()).toHaveLength(1));
    const proof = KeyChallengeV2AuthRequestSchema.parse(homes.requestsFor('/v1/auth')[0]?.input);
    expect(proof).toMatchObject({ publicKey: encodeBase64(locator), requireExistingAccount: true, proofSuite: 'ml-dsa-65' });
    await replacePassword();
    expect(AccountPasswordChangeRequestV1Schema.parse(homes.requestsFor(CHANGE)[0]?.input)).toMatchObject({
        kind: 'e2ee', action: 'recover', expectedCredentialRevision: 7,
        proof: { publicKey: encodedLocator, proofSuite: 'ml-dsa-65' },
        targetCredential: { envelope: { v: 2, homeId: 'srv_home_a', accountId: 'account-1', accountSigningPublicKey: encodedLocator } },
    });
    // Content sealed before the replacement opens only with the original content key.
    await waitForHomeGovernance(async () => expect(await TokenStorage.getCredentialsForServerUrl(HOME_A_URL, { serverId: homeAProfileId }))
        .toMatchObject({ secret: key, recoveryLocator: encodedLocator, legacyContentKey: rotated.legacyContentKey }));
});
it('hands the protected sign-in entry back only after recovering the exact Home', async () => {
    // The root gate read and admitted the pending destination from the recovery URL.
    const returnTo = '/?' + new URLSearchParams({
        [PROTECTED_DESTINATION_PARAM]: JSON.stringify(['/settings/account', 'srv_home_b', false, 'account-1']),
    });
    await mount('b', returnTo);
    await proveKey();
    expect(router.replace).not.toHaveBeenCalled();
    await replacePassword();
    await waitForHomeGovernance(() => expect(router.replace).toHaveBeenCalledWith(returnTo));
    expect(getActiveServerSnapshot().serverId).toBe(resolveServerProfileScopeIdForIdentifier(homeBProfileId));
});

it('activates the exact recovered Home before showing its content, with another Home focused', async () => {
    await recoverOnHomeB(); await waitForHomeGovernance(() => expect(router.replace).toHaveBeenCalledWith('/'));
    expect(getActiveServerSnapshot().serverId).toBe(resolveServerProfileScopeIdForIdentifier(homeBProfileId));
    await waitForHomeGovernance(async () => expect(await TokenStorage.getCredentialsForServerUrl(HOME_B_URL, { serverId: resolveServerProfileScopeIdForIdentifier(homeBProfileId) })).toEqual({ token, secret: key, encryptionOffAtMs: expect.any(Number) }));
});
it('retries local sign-in after the replacement committed and credential storage failed', async () => {
    await mount('b');
    await proveKey();
    let failedSave = false;
    local.setItemMock.mockImplementation((name, value) => {
        if (!failedSave && name.startsWith('auth_credentials__srv_')) {
            failedSave = true;
            throw new Error('Device credential storage unavailable');
        }
        local.store.set(name, value);
    });
    await replacePassword();
    await waitForHomeGovernance(() => {
        expect(failedSave).toBe(true);
        expect(screen!.findByTestId('e2ee-password-recovery-error')).not.toBeNull();
    });
    expect(screen!.findByTestId('e2ee-password-recovery-password')).toBeNull();
    expect(screen!.findByTestId('e2ee-password-recovery-confirm')).toBeNull();
    await primary(t('common.retry'));
    await waitForHomeGovernance(() => expect(router.replace).toHaveBeenCalledWith('/'));
    expect(homes.requestsFor(PREPARE)).toHaveLength(1);
    expect(homes.requestsFor(CHANGE)).toHaveLength(1);
    expect(getActiveServerSnapshot().serverId).toBe(resolveServerProfileScopeIdForIdentifier(homeBProfileId));
    expect(await TokenStorage.getCredentialsForServerUrl(HOME_B_URL, { serverId: homeBProfileId })).toMatchObject({ token, secret: key });
});
it('stays on recovery with a retry when the recovered Home cannot be activated', async () => {
    blockFocus = true; await recoverOnHomeB();
    await waitForHomeGovernance(() => expect(screen?.findByTestId('e2ee-password-recovery-destination-home')?.props.accessibilityRole, screen!.getTextContent()).toBe('alert'));
    expect(router.replace).not.toHaveBeenCalled(); blockFocus = false; await primary(t('common.retry'));
    await waitForHomeGovernance(() => expect(router.replace).toHaveBeenCalledWith('/'));
    expect(homes.requestsFor(CHANGE)).toHaveLength(1);
});
it('does not expose password replacement or persist credentials for a Plain Account', async () => {
    answerSecurity(homeAProfileId, 'plain'); await mount(); await proveKey();
    expect(screen!.findByTestId('e2ee-password-recovery-password')).toBeNull(); expect(homes.requestsFor(PREPARE)).toHaveLength(0); expect(homes.requestsFor(CHANGE)).toHaveLength(0);
    expect(await TokenStorage.getCredentialsForServerUrl(HOME_A_URL, { serverId: homeAProfileId })).toBeNull();
});
it('keeps a rejected recovery key effect-free', async () => {
    homes.answer(homeAProfileId, '/v1/auth', { status: 401, body: { error: 'invalid-signature' } });
    await mount(); await proveKey();
    expect(screen!.findByTestId('e2ee-password-recovery-password')).toBeNull(); expect(homes.requestsFor(SECURITY)).toHaveLength(0);
    expect(homes.requestsFor(PREPARE)).toHaveLength(0); expect(homes.requestsFor(CHANGE)).toHaveLength(0);
    expect(await TokenStorage.getCredentialsForServerUrl(HOME_A_URL, { serverId: homeAProfileId })).toBeNull();
});
it('retires the proven Account when the person backs out before choosing a password', async () => {
    await mount(); await proveKey(); await waitForHomeGovernance(() => expect(screen?.findByTestId('e2ee-password-recovery-password')).not.toBeNull());
    await screen!.pressByTestIdAsync('unauth-shell-back-chevron');
    expect(screen!.findByTestId('restore-manual-secret-input')).not.toBeNull(); expect(screen!.findByTestId('e2ee-password-recovery-password')).toBeNull();
    expect(homes.requestsFor(PREPARE)).toHaveLength(0); expect(homes.requestsFor(CHANGE)).toHaveLength(0);
    expect(await TokenStorage.getCredentialsForServerUrl(HOME_A_URL, { serverId: homeAProfileId })).toBeNull();
});
it('retires password preparation before effects when the exact Home target changes', async () => {
    let release!: () => void;
    answerPreparation(homeAProfileId, 'a', new Promise<void>(resolve => { release = resolve; }));
    await mount(); await proveKey(); await replacePassword(false);
    await waitForHomeGovernance(() => expect(homes.requestsFor(PREPARE)).toHaveLength(1));
    await screen!.update(root('b')); await waitForHomeGovernance(() => expect(screen?.findByTestId('restore-manual-secret-input')).not.toBeNull());
    await act(async () => { release(); });
    expect(homes.requestsFor(CHANGE)).toHaveLength(0);
    expect(await TokenStorage.getCredentialsForServerUrl(HOME_A_URL, { serverId: homeAProfileId })).toBeNull();
});
it.each([['local', 'c'], ['private network', 'd']] as const)('replaces the password at a Home without a configured address, reached by its %s address', async (_label, home) => {
    const url = HOME_URLS[home];
    const id = await homes.addHome({ name: 'Own Home', serverUrl: url, serverIdentityId: `srv_home_${home}`, accountId: 'account-1', credentials: { token, secret: key }, accountEncryptionMode: 'e2ee', active: false });
    await TokenStorage.removeCredentialsForServerUrl(url, { serverId: id });
    answerHome(id, home, null);
    await mount(home); await proveKey(); await replacePassword();
    expect(KeyChallengeV2AuthRequestSchema.parse(homes.requestsFor('/v1/auth')[0]?.input)).toMatchObject({ challengeId: `challenge-${home}`, requireExistingAccount: true });
    expect(homes.requestsFor(PREPARE)).toHaveLength(1);
    await waitForHomeGovernance(async () => expect(await TokenStorage.getCredentialsForServerUrl(url, { serverId: resolveServerProfileScopeIdForIdentifier(id) }), screen!.getTextContent()).toEqual({ token, secret: key, encryptionOffAtMs: expect.any(Number) }));
});
it.each(['the Home', 'another machine', 'another machine after the first step'])('asks who answers before the replacement password leaves (%s answers)', async (answers) => {
    const home = await homes.addHome({ name: 'Home C', serverUrl: HOME_C_URL, serverIdentityId: 'srv_home_c', accountId: 'account-1', credentials: { token, secret: key }, accountEncryptionMode: 'e2ee', active: false });
    await TokenStorage.removeCredentialsForServerUrl(HOME_C_URL, { serverId: home });
    answerHome(home, 'c');
    await mount('c'); await proveKey();
    await waitForHomeGovernance(() => expect(screen?.findByTestId('e2ee-password-recovery-password'), screen!.getTextContent()).not.toBeNull());
    const takeOver = () => homes.answer(home, '/v1/features', { body: createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'srv_another_machine' } } }) });
    if (answers === 'another machine') takeOver();
    let release = () => {};
    if (answers === 'another machine after the first step') answerPreparation(home, 'c', new Promise<void>(resolve => { release = () => { takeOver(); resolve(); }; }));
    const submission = replacePassword(answers === 'the Home');
    if (answers === 'another machine after the first step') await waitForHomeGovernance(() => expect(homes.requestsFor(PREPARE)).toHaveLength(1));
    release();
    await submission;

    if (answers === 'the Home') { expect(homes.requestsFor(PREPARE)).toHaveLength(1); return; }
    expect(homes.requestsFor(PREPARE)).toHaveLength(answers === 'another machine' ? 0 : 1);
    expect(homes.requestsFor(CHANGE)).toHaveLength(0);
    await waitForHomeGovernance(() => expect(screen!.getTextContent()).toContain(t('errors.homeIdentityMismatch', { home: 'Home C' })));
    expect(screen!.findByTestId('e2ee-password-recovery-password')!.props.value).toBe(PASSWORD);
});

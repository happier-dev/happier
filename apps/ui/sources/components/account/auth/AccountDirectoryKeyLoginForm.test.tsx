import { createDirectoryEnrollmentFixture } from '@/dev/testkit/fixtures/directoryEnrollment';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDeferred, createRootLayoutFeaturesResponse, renderScreen } from '@/dev/testkit';
import { Platform } from 'react-native';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { cancelPendingDirectoryHomeEnrollment } from '@/sync/ops/accountDirectory/enrollDirectoryHome';

import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY, TokenStorage } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import { keyChallengeV2Fixture } from '@/dev/testkit/fixtures/authChallengeFixtures';
import type { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { setRuntimeFetch, resetRuntimeFetch } from '@/utils/system/runtimeFetch';

const secureStore = vi.hoisted(() => {
    const values = new Map<string, string>();
    return {
        values,
        getItemAsync: async (key: string) => values.get(key) ?? null,
        setItemAsync: vi.fn(async (key: string, value: string) => { values.set(key, value); }),
        deleteItemAsync: async (key: string) => { values.delete(key); },
    };
});
vi.mock('expo-secure-store', () => secureStore);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
const keyLoginSecret = new Uint8Array(32);
const generatedSecret = vi.hoisted(() => new Uint8Array(32).fill(7));
// Only generated key randomness is fixed; login, credential custody and label opening stay real.
vi.mock('@/platform/cryptoRandom', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/platform/cryptoRandom')>(),
    getRandomBytesAsync: async () => generatedSecret.slice(),
}));
const boundary = vi.hoisted(() => ({ request: vi.fn() }));
const modalBoundary = vi.hoisted(() => ({ show: vi.fn<typeof import('@/modal').Modal.show>(() => 'generated-key-backup') }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => {
    const module = (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module;
    return { ...module, Modal: { ...module.Modal, show: modalBoundary.show } };
});

const { AuthProvider } = await import('@/auth/context/AuthContext');
const { AccountDirectoryKeyLoginForm } = await import('./AccountDirectoryKeyLoginForm');
// Bind the app graph to the platform mocks above before loading the storage isolation helper.
const { installTokenStorageTestIsolation } = await import('@/auth/storage/tokenStorage.testHelpers');
installTokenStorageTestIsolation('account_directory_key_form');

function renderForm(form: React.ReactElement) {
    return renderScreen(<AuthProvider initialCredentials={null}>{form}</AuthProvider>);
}
function directoryChallenge(origin: string, serverIdentityId: string) {
    return Response.json(keyChallengeV2Fixture({
        challengeId: 'directory-challenge', nonce: 'nonce',
        audience: { origin, serverIdentityId },
    }));
}
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

let browser: ReturnType<typeof installLocalStorageMock>;
let restoreLocks: () => void;
let restorePlatform: (() => void) | undefined;
let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
beforeEach(() => {
    browser = installLocalStorageMock();
    restoreLocks = installWebLockManagerMock().restore;
    modalBoundary.show.mockClear();
    secureStore.values.clear();
    secureStore.setItemAsync.mockReset();
    boundary.request.mockReset();
    setRuntimeFetch((input, init) => {
        const url = new URL(String(input));
        return boundary.request(url.origin, `${url.pathname}${url.search}`, init);
    });
});
afterEach(async () => { await screen?.unmount(); screen = undefined; await cancelPendingDirectoryHomeEnrollment(); resetRuntimeFetch(); restoreLocks(); browser.restore(); restorePlatform?.(); restorePlatform = undefined; });

it.each(['login', 'provision'] as const)('keeps a reached service refusal distinct from unreachability during %s', async (mode) => {
    const fixture = createDirectoryHttpFixture();
    boundary.request.mockImplementation(async (_endpoint: string, path: string) => {
        if (path === '/v1/auth/account-directory/challenge') return directoryChallenge(fixture.service.canonicalServerUrl, fixture.service.serverIdentityId);
        return Response.json({ error: 'invalid_request' }, { status: 409 });
    });
    const onResult = vi.fn();
    screen = await renderForm(<AccountDirectoryKeyLoginForm service={fixture.service} serviceName="Directory"
        mode={mode} intent={{ kind: 'refresh' }} onBack={() => {}} onResult={onResult} />);
    if (mode === 'login') {
        await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', 'A'.repeat(43)); });
        await screen.pressByTestIdAsync('restore-manual-submit');
    }
    await vi.waitFor(() => expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ kind: 'relink_required' })));
    expect(screen.getTextContent()).toContain(t('settingsAccount.accountServiceOAuth.errors.invalid.title'));
    expect(screen.getTextContent()).not.toContain(t('welcome.serverUnavailableTitle'));
    expect(screen.getTextContent()).not.toContain(t('welcome.signInServiceUnavailableTitle'));
    expect(modalBoundary.show).not.toHaveBeenCalled();
    if (mode === 'provision') {
        expect(screen.findByType(SurfaceStateCard).props.reason).toBe(t('settingsAccount.accountServiceOAuth.errors.invalid.body'));
    }
});

it('keeps a wrong recovery key on the form with its existing sentence', async () => {
    const fixture = createDirectoryHttpFixture();
    boundary.request.mockImplementation(async (_endpoint: string, path: string) => {
        if (path === '/v1/auth/account-directory/challenge') return directoryChallenge(fixture.service.canonicalServerUrl, fixture.service.serverIdentityId);
        return Response.json({ error: 'invalid-signature' }, { status: 401 });
    });
    const onResult = vi.fn();
    screen = await renderForm(<AccountDirectoryKeyLoginForm service={fixture.service} serviceName="Directory"
        mode="login" intent={{ kind: 'refresh' }} onBack={() => {}} onResult={onResult} />);

    await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', 'A'.repeat(43)); });
    await screen.pressByTestIdAsync('restore-manual-submit');

    await vi.waitFor(() => expect(screen!.findByTestId('restore-manual-secret-error')?.props.children)
        .toBe(t('errors.recoveryKeyDoesNotOpenAccount')));
    expect(onResult).not.toHaveBeenCalled();
    expect(screen.findByTestId('restore-manual-secret-input')?.props.value).toBe('A'.repeat(43));
});

it('retains the chosen Home through exact Account reauthentication', async () => {
    const fixture = createDirectoryHttpFixture({ directoryRecoverySecret: keyLoginSecret });
    fixture.state.homes.push({ ...fixture.home, homeServerIdentityId: 'srv_other', label: 'Other Home',
        canonicalServerUrl: 'https://other.test',
        connectionDescriptor: { ...fixture.home.connectionDescriptor, homeServerIdentityId: 'srv_other',
            canonicalServerUrl: 'https://other.test', endpoints: [{ kind: 'https', url: 'https://other.test' }] },
    });
    fixture.state.preferredHomeServerIdentityId = null;
    fixture.state.homes = fixture.state.homes.map((home) => ({ ...home, preferred: false }));
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/account-directory/challenge') return directoryChallenge(fixture.service.canonicalServerUrl, fixture.service.serverIdentityId);
        if (path === '/v1/auth/account-directory') return Response.json({ token: fixture.directoryToken });
        return fixture.request(endpoint, path, init);
    });
    const onResult = vi.fn();
    screen = await renderForm(<AccountDirectoryKeyLoginForm service={fixture.service} serviceName="Directory"
        intent={{ kind: 'enter', target: { kind: 'automatic' } }} onBack={() => {}} onResult={onResult} />);
    const login = async () => {
        await act(async () => { screen!.findByTestId('restore-manual-secret-input')!.props.onChangeText('A'.repeat(43)); });
        await screen!.pressByTestIdAsync('restore-manual-submit');
    };
    await login();
    await vi.waitFor(() => expect(onResult).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'choose_home' })));
    fixture.state.directoryStatus = 401;
    await screen.pressByTestIdAsync(`account-service-choose-home-${fixture.home.homeServerIdentityId}`);
    await vi.waitFor(() => expect(onResult).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'failure', recovery: 'reauthenticate_account' })));
    await screen.pressByTestIdAsync('account-service-continuation-failure-action');
    fixture.state.directoryStatus = 200;
    fixture.state.homes = [];
    await login();
    await vi.waitFor(() => expect(onResult).toHaveBeenLastCalledWith({ kind: 'explicit_target_not_linked', homeServerIdentityId: fixture.home.homeServerIdentityId }));
});

it('signs in to the unlinked Home from Welcome and cancels that attempt on Back', async () => {
    const { accountDirectoryAuthClient } = await import('@/auth/accountDirectory/accountDirectoryAuthClient');
    const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
    const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
    const fixture = createDirectoryHttpFixture({ directoryRecoverySecret: keyLoginSecret });
    fixture.state.homes = [];
    fixture.state.preferredHomeServerIdentityId = null;
    const homeUrl = fixture.home.canonicalServerUrl;
    const homeSignIn = createDeferred<Response>();
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (endpoint === fixture.service.endpointUrl) {
            if (path === '/v1/auth/account-directory/challenge') {
                return directoryChallenge(fixture.service.canonicalServerUrl, fixture.service.serverIdentityId);
            }
            if (path === '/v1/auth/account-directory') return Response.json({ token: fixture.directoryToken });
        }
        if (endpoint === homeUrl) {
            if (path === '/v1/features') return Response.json({
                ...createRootLayoutFeaturesResponse({ capabilities: {
                    serverIdentity: { serverIdentityId: fixture.home.homeServerIdentityId },
                    auth: { keyChallenge: { v2: true } },
                } }),
                homeConnectionDescriptor: fixture.home.connectionDescriptor,
            });
            if (path === '/v1/auth/challenge') return directoryChallenge(homeUrl, fixture.home.homeServerIdentityId);
            if (path === '/v1/auth') return homeSignIn.promise;
        }
        return fixture.request(endpoint, path, init);
    });
    await adoptHomeProfile({
        descriptor: fixture.home.connectionDescriptor, suggestedName: fixture.home.label,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation',
    });
    const discovery = await accountDirectoryAuthClient.discoverAuthenticationMethods({ endpointUrl: fixture.service.endpointUrl });
    if (discovery.kind !== 'supported_account_service') throw new Error(discovery.kind);
    expect(discovery.keyLoginAvailable).toBe(true);
    const onResult = vi.fn();
    screen = await renderForm(<OnboardingWizardSurface layout="portrait" isDesktopShell={false}
        authEntryOptions={{
            authenticationCatalog: { provenance: 'structured', methods: [] },
            authenticationActions: [], serverAvailability: 'ready', authEntryUnavailable: false,
            serverUrlForCopy: homeUrl, showAuthActions: false, retryServerCheck: () => {},
        }}
        accountServiceEntry={{
            effectiveSignInService: { kind: 'no_target_default', endpoint: fixture.service.endpointUrl },
            endpoint: { url: fixture.service.endpointUrl, source: 'user' },
            status: 'ready', discovery, transport: {}, retry: () => {},
        }}
        accountContinuationIntent={{ kind: 'enter', target: { kind: 'explicit', homeServerIdentityId: fixture.home.homeServerIdentityId } }}
        onAccountDirectoryKeyResult={onResult} />);
    try {
        expect(screen.findByTestId('welcome-account-service-key'), screen.getTextContent()).not.toBeNull();
        await screen.pressByTestIdAsync('welcome-account-service-key');
        await act(async () => screen!.changeTextByTestId('restore-manual-secret-input', encodeBase64(keyLoginSecret, 'base64url')));
        await screen.pressByTestIdAsync('restore-manual-submit');
        const signInToHome = 'account-service-continuation-explicit_target_not_linked-action';
        await vi.waitFor(() => expect(screen!.findByTestId(signInToHome)).not.toBeNull());
        await screen.pressByTestIdAsync(signInToHome);

        const homeKey = 'home-auth-key_challenge-login-keyed';
        await vi.waitFor(() => expect(screen!.findByTestId(homeKey)).not.toBeNull());
        await screen.pressByTestIdAsync(homeKey);
        const homeSecret = new Uint8Array(32).fill(7);
        await act(async () => screen!.changeTextByTestId('restore-manual-secret-input', encodeBase64(homeSecret, 'base64url')));
        await screen.pressByTestIdAsync('restore-manual-submit');
        await vi.waitFor(() => expect(boundary.request.mock.calls
            .filter(([endpoint, , init]) => endpoint === homeUrl && init?.method === 'POST')
            .map(([, path]) => path)).toContain('/v1/auth'));
        const homeRequest = boundary.request.mock.calls.find(([endpoint, path]) => endpoint === homeUrl && path === '/v1/auth');
        const signal = homeRequest?.[2]?.signal;
        expect(signal?.aborted).toBe(false);

        await screen.pressByTestIdAsync('onboarding-wizard-back');
        await vi.waitFor(() => expect(signal?.aborted).toBe(true));
        expect(screen.findByTestId('welcome-account-service-key')).not.toBeNull();
    } finally {
        await act(async () => { homeSignIn.resolve(Response.json({ token: fixture.token })); });
    }
    expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: fixture.home.homeServerIdentityId })).toBeNull();
});

it('keeps an account-only success visible for the invoking surface to acknowledge', async () => {
    const fixture = createDirectoryHttpFixture({ directoryRecoverySecret: keyLoginSecret });
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/account-directory/challenge') return directoryChallenge(fixture.service.canonicalServerUrl, fixture.service.serverIdentityId);
        if (path === '/v1/auth/account-directory') return Response.json({ token: fixture.directoryToken });
        return fixture.request(endpoint, path, init);
    });
    const onResult = vi.fn();
    screen = await renderForm(<AccountDirectoryKeyLoginForm service={fixture.service} serviceName="Directory"
        intent={{ kind: 'refresh' }} onBack={() => {}} onResult={onResult} />);

    await act(async () => { screen!.findByTestId('restore-manual-secret-input')!.props.onChangeText('A'.repeat(43)); });
    await screen.pressByTestIdAsync('restore-manual-submit');

    await vi.waitFor(() => {
        expect(onResult).toHaveBeenLastCalledWith({ kind: 'account_connected' });
        expect(screen!.findByTestId('account-service-continuation-account_connected')).not.toBeNull();
    });
});

it('signs a person in to the service and its own Home with a replaced recovery key, entered once', async () => {
    const previousSecret = new Uint8Array(32).fill(7);
    const currentSecret = new Uint8Array(32).fill(8);
    const fixture = createDirectoryHttpFixture({ sameServiceHome: true, directoryRecoverySecret: previousSecret });
    fixture.state.approval = 'approved';
    const rotated = await createRotatedRecoveryAccountFixture({ homeId: fixture.service.serverIdentityId,
        accountId: 'account-directory', previousSecret, currentSecret });
    const proofs: unknown[] = [];
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/account-directory/challenge' || path === '/v1/auth/challenge') {
            return directoryChallenge(fixture.service.canonicalServerUrl, fixture.service.serverIdentityId);
        }
        if (path === '/v1/auth/account-directory' || path === '/v1/auth') {
            proofs.push(JSON.parse(String(init?.body)));
            return Response.json({ token: path === '/v1/auth' ? fixture.token : fixture.directoryToken });
        }
        if (path === '/v1/account/encryption/currentness') return Response.json(rotated.currentness);
        if (path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) return Response.json(rotated.historyResponse);
        return fixture.request(endpoint, path, init);
    });
    const onResult = vi.fn();
    screen = await renderForm(<AccountDirectoryKeyLoginForm service={fixture.service} serviceName="Directory"
        intent={{ kind: 'enter', target: { kind: 'automatic' } }} onBack={() => {}} onResult={onResult} />);
    await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', formatRecoveryKey(currentSecret, rotated.locator)); });
    await screen.pressByTestIdAsync('restore-manual-submit');

    await vi.waitFor(() => expect(onResult).toHaveBeenLastCalledWith(expect.objectContaining({ homeCredentialCommitted: true })));
    // Every proof names the person's existing Account, so the new key can never create a second one.
    expect(proofs).not.toEqual([]);
    for (const proof of proofs) expect(proof).toMatchObject({ publicKey: encodeBase64(rotated.locator), requireExistingAccount: true });
    expect(await TokenStorage.getCredentialsForServerUrl(fixture.service.endpointUrl, { serverId: fixture.service.serverIdentityId })).toEqual({
        token: fixture.token, secret: encodeBase64(currentSecret, 'base64url'),
        recoveryLocator: rotated.recoveryLocator, legacyContentKey: rotated.legacyContentKey,
        encryptionOffAtMs: expect.any(Number),
    });
});

it.each(['approval_required', 'home_enrolled', 'modal_host_closed'] as const)('backs up a generated key before Home continuation (%s)', async (continuation) => {
    const sameServiceHome = continuation === 'home_enrolled';
    const fixture = createDirectoryHttpFixture({ directoryRecoverySecret: generatedSecret, sameServiceHome });
    const enrollment = createDirectoryEnrollmentFixture(fixture.service.serverIdentityId, fixture.state.me.accountId, fixture.directoryToken);
    if (sameServiceHome) {
        fixture.state.approval = 'approved';
        fixture.state.mode = 'e2ee';
    }
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/account-directory/challenge') return directoryChallenge(fixture.service.canonicalServerUrl, fixture.service.serverIdentityId);
        if (path === '/v1/auth/account-directory') {
            enrollment.created(JSON.parse(String(init?.body)).publicKey);
            return Response.json({ token: fixture.directoryToken });
        }
        if (path === '/v1/account/encryption' && init?.method === 'PATCH') return enrollment.request(init);
        if (path === '/v1/auth/challenge') return directoryChallenge(fixture.service.canonicalServerUrl, fixture.service.serverIdentityId);
        if (path === '/v1/auth') return Response.json({ token: fixture.token });
        return fixture.request(endpoint, path, init);
    });
    const onResult = vi.fn();
    const onBack = vi.fn();
    screen = await renderForm(<AccountDirectoryKeyLoginForm service={fixture.service} serviceName="Directory" mode="provision"
        intent={sameServiceHome ? { kind: 'enroll', homeServerIdentityId: fixture.home.homeServerIdentityId }
            : { kind: 'enter', target: { kind: 'automatic' } }} onBack={onBack} onResult={onResult} />);
    await vi.waitFor(() => expect(modalBoundary.show).toHaveBeenCalledTimes(1));
    expect(onResult).not.toHaveBeenCalled();
    const enrolled = enrollment.read();
    expect(enrolled).not.toBeNull();
    const modal = modalBoundary.show.mock.calls[0][0];
    const backup = modal.props as React.ComponentProps<typeof SecretKeyBackupModal>;
    if (continuation === 'modal_host_closed') {
        await screen.unmount();
        screen = undefined;
        await act(async () => { modal.onHostUnmount!(); });
        expect(onBack).not.toHaveBeenCalled();
        expect(onResult).not.toHaveBeenCalled();
        expect((backup.secret as Uint8Array).every(byte => byte === 0)).toBe(true);
        return;
    }
    await act(async () => { await backup.onSaved!(); });

    await vi.waitFor(() => {
        expect(onResult).toHaveBeenLastCalledWith(expect.objectContaining({ kind: continuation }));
        expect(screen!.findByTestId(`account-service-continuation-${continuation}`)).not.toBeNull();
    });
    if (sameServiceHome) {
        expect(await TokenStorage.getCredentialsForServerUrl(fixture.service.endpointUrl, { serverId: fixture.service.serverIdentityId }))
            .toMatchObject({ token: fixture.token, secret: encodeBase64(generatedSecret, 'base64url') });
    }
    expect(modalBoundary.show).toHaveBeenCalledTimes(1);
    expect(enrollment.read()).toEqual(enrolled);
    expect(boundary.request.mock.calls.every(([endpoint]) => endpoint === fixture.service.endpointUrl || endpoint === fixture.home.canonicalServerUrl)).toBe(true);
});

it.each(['onSaved', 'onDefer'] as const)('shows the generated key when the form retires during sign-up, then cancels on %s', async (acknowledge) => {
    const fixture = createDirectoryHttpFixture({ directoryRecoverySecret: generatedSecret });
    const signUp = createDeferred<Response>();
    let current = true;
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/account-directory/challenge') return directoryChallenge(fixture.service.canonicalServerUrl, fixture.service.serverIdentityId);
        if (path === '/v1/auth/account-directory') return signUp.promise;
        return fixture.request(endpoint, path, init);
    });
    const onResult = vi.fn();
    screen = await renderForm(<AccountDirectoryKeyLoginForm service={fixture.service} serviceName="Directory"
        mode="provision" intent={{ kind: 'refresh' }} isCurrent={() => current} onBack={vi.fn()} onResult={onResult} />);
    await vi.waitFor(() => expect(boundary.request).toHaveBeenCalledWith(
        fixture.service.endpointUrl, '/v1/auth/account-directory', expect.anything(),
    ));
    current = false;
    await act(async () => { signUp.resolve(Response.json({ token: fixture.directoryToken })); });

    await vi.waitFor(() => expect(modalBoundary.show).toHaveBeenCalledTimes(1));
    expect(onResult).not.toHaveBeenCalled();
    const backup = modalBoundary.show.mock.calls[0][0].props as React.ComponentProps<typeof SecretKeyBackupModal>;
    expect(backup.secret).toEqual(generatedSecret);
    await screen.unmount();
    screen = undefined;
    await act(async () => { await backup[acknowledge]!(); });

    expect(onResult.mock.calls).toEqual([[{ kind: 'cancelled' }]]);
    expect(fixture.state.calls.some(({ path }) => path === '/v1/account-directory/homes')).toBe(false);
});

it.each(['leave during save', 'save fails'] as const)('offers the confirmed Account Service key when %s', async (interruption) => {
    const fixture = createDirectoryHttpFixture({ directoryRecoverySecret: generatedSecret });
    const enrollment = createDirectoryEnrollmentFixture(fixture.service.serverIdentityId, fixture.state.me.accountId, fixture.directoryToken);
    let registeredPublicKey: unknown;
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/account-directory/challenge') return directoryChallenge(fixture.service.canonicalServerUrl, fixture.service.serverIdentityId);
        if (path === '/v1/auth/account-directory') {
            const body = JSON.parse(String(init?.body));
            if (body.requireExistingAccount) {
                if (body.publicKey !== registeredPublicKey) return Response.json({ error: 'invalid_request' }, { status: 409 });
            } else {
                expect(registeredPublicKey).toBeUndefined();
                registeredPublicKey = body.publicKey;
                enrollment.created(body.publicKey);
            }
            return Response.json({ token: fixture.directoryToken });
        }
        if (path === '/v1/account/encryption' && init?.method === 'PATCH') return enrollment.request(init);
        return fixture.request(endpoint, path, init);
    });

    const saving = vi.fn();
    const releaseSave = createDeferred<void>();
    const previousPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { ...previousPlatform, value: 'ios' });
    restorePlatform = () => Object.defineProperty(Platform, 'OS', previousPlatform);
    secureStore.setItemAsync.mockImplementation(async (key, value) => {
        if (key.startsWith(ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY) && saving.mock.calls.length === 0) {
            saving();
            await releaseSave.promise;
            if (interruption === 'save fails') throw new Error('Account Service credential write failed');
        }
        secureStore.values.set(key, value);
    });
    const onResult = vi.fn();
    try {
        screen = await renderForm(<AccountDirectoryKeyLoginForm service={fixture.service} serviceName="Directory"
            mode="provision" intent={{ kind: 'enter', target: { kind: 'automatic' } }} onBack={vi.fn()} onResult={onResult} />);
        await vi.waitFor(() => expect({
            startedSaving: saving.mock.calls.length > 0,
            disposition: onResult.mock.calls[0]?.[0]?.kind ?? null,
            disclosureAlreadyShown: modalBoundary.show.mock.calls.length > 0,
        }).toEqual({ startedSaving: true, disposition: null, disclosureAlreadyShown: false }));
        expect(typeof registeredPublicKey).toBe('string');
        expect(modalBoundary.show).not.toHaveBeenCalled();
        if (interruption === 'leave during save') {
            await screen.unmount();
            screen = undefined;
        }
    } finally {
        await act(async () => { releaseSave.resolve(); });
    }

    await vi.waitFor(() => expect(modalBoundary.show).toHaveBeenCalledOnce());
    expect(onResult).not.toHaveBeenCalled();
    const backup = modalBoundary.show.mock.calls[0]![0].props as React.ComponentProps<typeof SecretKeyBackupModal>;
    const secret = backup.secret as Uint8Array;
    const recoveryKey = formatRecoveryKey(secret);
    const target = { endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId };
    if (interruption === 'leave during save') {
        expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toEqual({ token: fixture.directoryToken });
    }
    await act(async () => { await backup.onSaved!(); });
    expect(secret.every(byte => byte === 0)).toBe(true);
    expect(fixture.state.calls.some(({ path }) => path === '/v1/account-directory/homes')).toBe(false);

    if (interruption === 'leave during save') {
        expect(onResult).toHaveBeenCalledExactlyOnceWith({ kind: 'cancelled' });
        expect(await TokenStorage.accountDirectoryAuthCredentials.remove(target)).toBe(true);
        const returned = vi.fn();
        screen = await renderForm(<AccountDirectoryKeyLoginForm service={fixture.service} serviceName="Directory"
            mode="login" intent={{ kind: 'refresh' }} onBack={vi.fn()} onResult={returned} />);
        await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', recoveryKey); });
        await screen.pressByTestIdAsync('restore-manual-submit');
        await vi.waitFor(() => expect(returned).toHaveBeenCalledWith(expect.objectContaining({ kind: 'account_connected' })));
    } else {
        expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ kind: 'failed' }));
    }
    expect(modalBoundary.show).toHaveBeenCalledOnce();
});

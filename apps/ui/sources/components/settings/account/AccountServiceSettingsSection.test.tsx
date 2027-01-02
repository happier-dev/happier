import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { derivePasswordAuthenticationKey } from '@/auth/password/preparePasswordCredential';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from "@happier-dev/protocol/auth/accountPasswordCredential";
import { preparePasswordCredentialMaterialV1 } from '@/auth/password/preparePasswordCredential';
import { recoverPasswordEnvelopeSecret } from '@/auth/password/recoverPasswordEnvelopeSecret';
import { keyChallengeV2Fixture } from '@/dev/testkit/fixtures/authChallengeFixtures';
import { createDirectoryEnrollmentFixture } from '@/dev/testkit/fixtures/directoryEnrollment';
import type { RecoveryKeyUnlockModal } from '@/components/account/RecoveryKeyUnlockModal';
import { NATIVE_AUTH_EMAIL_PRELOGIN_PATH_V1, NATIVE_AUTH_EMAIL_UNLOCK_PATH_V1 } from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeferred, renderScreen as renderBaseScreen } from '@/dev/testkit';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { AuthProvider } from '@/auth/context/AuthContext';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
installDisconnectedServerSocketBoundary();
async function renderScreen(element: React.ReactElement) {
    return renderBaseScreen(<AuthProvider initialCredentials={null}>{element}</AuthProvider>);
}
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDirectoryHttpFixture, toAccountDirectoryHomeWire } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { TokenStorage, digestAccountDirectoryCredentialToken } from '@/auth/storage/tokenStorage';
import {
    adoptHomeProfile,
    getActiveServerSnapshot,
    listServerProfiles,
    removeServerProfile,
    resolveServerProfileScopeId,
    resolveSelectedAccountServiceEndpoint,
    setAccountServiceEndpoint,
    setActiveServerId,
    setServerProfileIdentityForUrl,
    upsertServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { readKnownServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { t } from '@/text';
import { Modal } from '@/modal';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { AccountDirectorySession } from '@/sync/domains/accountDirectory/accountDirectorySession';
import { completeAccountServicePostAuth, type AccountPostAuthResult } from '@/sync/ops/accountDirectory/completeAccountServicePostAuth';
import { cancelPendingDirectoryHomeEnrollment, getPendingDirectoryHomeEnrollment } from '@/sync/ops/accountDirectory/enrollDirectoryHome';
import { ENROLLMENT_POLL_IDLE_DELAY_MS } from '@/auth/enrollment/enrollmentPollingBackoff';
import { router } from 'expo-router';
import { Linking } from 'react-native';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import {
    ACCOUNT_DIRECTORY_ERROR_CODES_V1,
    ACCOUNT_DIRECTORY_PREFERRED_HOME_HTTP_PATH_V1,
    buildAccountDirectoryHomeHttpPathV1,
} from '@happier-dev/protocol/auth/accountDirectory';

installTokenStorageWebPlatformMocks();
const boundary = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        hostReadsPolicy: true,
        prepareBinding: async () => ({ status: 'unbound' }),
        prepareManagedBinding: async (_origin: string, reference: string, _locked: boolean, _policy: string | null, scope: string) => (
            scope === 'accountService' && reference === 'service-grant'
                ? { status: 'ready', bindingId: reference }
                : { status: 'failed', code: 'client_certificate_unavailable' }
        ),
        startEndpoint: async (_origin: string, bindingId: string) => ({ handle: bindingId, port: 49_151, capability: bindingId }),
        stopEndpoint: async () => {},
        isEndpointListening: async () => true,
        addListener: () => ({ remove() {} }),
    },
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// This settings slice does not render streaming markdown; keep the native SDK outside its boundary.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Account Service settings do not render streaming markdown'); },
}));

import { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import { formatRecoveryKeyForDisplay } from '@/auth/recovery/secretKeyBackup';
import { AuthenticatedAccountEntryRouteSurface } from '@/components/navigation/accountEntry/AuthenticatedAccountEntryRouteSurface';
import { parseAuthenticatedAccountEntryRoute, type AuthenticatedAccountEntryHref } from '@/components/navigation/accountEntry/authenticatedAccountEntryRoute';

import { AccountServiceSettingsSection } from './AccountServiceSettingsSection';

/** Non-secret binding to the Account credential a continuation was created under. */
let accountCredentialTokenDigest: string;

describe('Account Service settings continuation composition', () => {
    let fixture: ReturnType<typeof createDirectoryHttpFixture>;
    let restore: () => void;
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    beforeEach(async () => {
        installPasswordKdfWorkerBoundary();
        restore = installLocalStorageMock().restore;
        fixture = createDirectoryHttpFixture();
        accountCredentialTokenDigest = await digestAccountDirectoryCredentialToken(fixture.directoryToken);
        boundary.request.mockImplementation(fixture.request);
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            return boundary.request(url.origin, url.pathname + url.search, init);
        });
        await setAccountServiceEndpoint({ url: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId, source: 'user' });
        await TokenStorage.accountDirectoryAuthCredentials.set({ endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId }, { token: fixture.directoryToken });
    });
    afterEach(async () => {
        await screen?.unmount();
        screen = undefined;
        vi.unstubAllGlobals();
        await cancelPendingDirectoryHomeEnrollment();
        await TokenStorage.removeCredentialsForServerUrl(fixture.home.canonicalServerUrl, {
            serverId: fixture.home.homeServerIdentityId,
        });
        for (const profile of listServerProfiles()) {
            await removeServerProfile(profile.id);
        }
        restore();
    });

    it('loads the real Directory without inferring enrollment from persisted sign-in', async () => {
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-home-srv_home_b')).not.toBeNull());
        expect(fixture.state.calls.some(({ path }) => path.includes('login-assertion') || path === '/v1/auth/home-login')).toBe(false);
        expect(getPendingDirectoryHomeEnrollment()).toBeNull();
    });

    it.each([false, true])('shows a Home adoption failure on the matching row (another Home present: %s)', async (includeValidHome) => {
        const { home } = fixture;
        const conflictingHome = {
            ...home,
            homeServerIdentityId: 'srv_conflicting_home',
            canonicalServerUrl: 'https://conflicting-home.test',
            label: 'Conflicting Home',
            preferred: false,
            connectionDescriptor: {
                ...home.connectionDescriptor,
                homeServerIdentityId: 'srv_conflicting_home',
                canonicalServerUrl: 'https://conflicting-home.test',
                endpoints: [{ kind: 'https' as const, url: 'https://conflicting-home.test' }],
            },
        };
        await adoptHomeProfile({
            descriptor: { ...conflictingHome.connectionDescriptor, homeServerIdentityId: 'srv_saved_at_same_address' },
            source: 'account-directory',
        });
        fixture.state.homes = [];
        fixture.state.preferredHomeServerIdentityId = null;
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-directory-empty')).not.toBeNull());

        fixture.state.homes = includeValidHome ? [conflictingHome, { ...home, preferred: false }] : [conflictingHome];
        await screen.pressByTestIdAsync('settings-account-service-homes-refresh');

        const failure = t('settingsAccount.accountServiceHomeConnectionFailed');
        const rowSubtitle = (id: string) => screen!.findAll((node) => (
            node.props?.testID === `settings-account-service-home-${id}` && 'subtitle' in node.props
        ))[0]?.props.subtitle;
        await vi.waitFor(() => expect(rowSubtitle(conflictingHome.homeServerIdentityId)).toBe(failure));
        if (includeValidHome) {
            expect(screen.findByTestId('settings-account-service-home-srv_home_b')).not.toBeNull();
            expect(rowSubtitle(home.homeServerIdentityId)).toBeUndefined();
        }
    });

    it('loads the signed Directory for the managed service without offering a change', async () => {
        // Native startup hands the policy to the renderer through the web runtime config.
        onTestFinished(installWebLockManagerMock().restore);
        vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
        vi.stubGlobal('isTauri', true);
        const browser = new JSDOM('');
        onTestFinished(() => browser.window.close());
        vi.stubGlobal('document', browser.window.document);
        if (typeof window === 'undefined') vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
        const runtime = window as unknown as { __HAPPIER_WEB_RUNTIME_CONFIG__?: unknown };
        runtime.__HAPPIER_WEB_RUNTIME_CONFIG__ = { organizationPolicyJson: JSON.stringify({ schemaVersion: 1, organization: 'Example Co',
            accountService: { url: fixture.service.endpointUrl, locked: true } }) };
        try {
            expect(await TokenStorage.accountDirectoryAuthCredentials.set({
                endpoint: fixture.service.endpointUrl,
                serverIdentityId: fixture.service.serverIdentityId,
            }, { token: fixture.directoryToken })).toBe(true);
            screen = await renderScreen(<ListPresentationProvider value="page"><AccountServiceSettingsSection /></ListPresentationProvider>);
            await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-home-srv_home_b')).not.toBeNull());
            expect(screen.findByTestId('organization-policy-accountService')).not.toBeNull();
            expect(screen.findByTestId('settings-account-service-change-service')).toBeNull();
            expect(screen.findByTestId('settings-account-service-notice-change')).toBeNull();
            const menuActions = screen.findAllByType(ItemRowActions).flatMap((node) => node.props.actions.map((action: { id: string }) => action.id));
            expect(menuActions).not.toContain('settings-account-service-change');
        } finally {
            delete runtime.__HAPPIER_WEB_RUNTIME_CONFIG__;
            vi.unstubAllGlobals();
            installPasswordKdfWorkerBoundary();
        }
    });

    it('changes the sign-in service in place, saving it only on "Use"', async () => {
        const otherEndpoint = 'https://studio-accounts.test';
        const homeEndpoint = 'https://plain-home.test';
        boundary.request.mockImplementation(async (requestEndpoint: string, path: string, init?: RequestInit) => {
            if (requestEndpoint === otherEndpoint) {
                return fixture.request(fixture.service.endpointUrl, path, init).then(async (response) => (
                    path === '/v1/features'
                        ? new Response(JSON.stringify({
                            ...createRootLayoutFeaturesResponse({ capabilities: {
                                serverIdentity: { serverIdentityId: 'srv_studio' }, accountDirectory: fixture.service.capability,
                                server: { canonicalServerUrl: otherEndpoint }, auth: { keyChallenge: { v2: true } },
                            } }),
                            accountServicePresentation: { v: 1, displayName: 'Studio Accounts' },
                        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
                        : response
                ));
            }
            if (requestEndpoint === homeEndpoint && path === '/v1/features') {
                return new Response(JSON.stringify(createRootLayoutFeaturesResponse({
                    capabilities: { serverIdentity: { serverIdentityId: 'srv_plain_home' } },
                })), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            return fixture.request(requestEndpoint, path, init);
        });
        const before = resolveSelectedAccountServiceEndpoint();
        // Section actions render in page presentation, as on the Account page.
        screen = await renderScreen(<ListPresentationProvider value="page"><AccountServiceSettingsSection /></ListPresentationProvider>);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-identity')).not.toBeNull());

        await act(async () => {
            await screen!.findByTestId('settings-account-service-change-service')!.props.onPress();
        });
        expect(screen.findByTestId('settings-account-service-chooser')).not.toBeNull();
        expect(screen.findByTestId('settings-account-service-selection')).toBeNull();
        await act(async () => {
            await screen!.findByTestId('settings-account-service-choice-another')!.props.onPress();
        });

        const address = () => screen!.findByTestId('settings-account-service-address')!;
        const check = async () => {
            await act(async () => { await screen!.findByTestId('settings-account-service-check')!.props.onPress(); });
        };
        await act(async () => { address().props.onChangeText('studio example'); });
        await check();
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-chooser-error')).not.toBeNull());

        await act(async () => { address().props.onChangeText(homeEndpoint); });
        await check();
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-chooser-error')).not.toBeNull());
        expect(screen.findByTestId('settings-account-service-use')?.props.disabled).toBe(true);

        await act(async () => { address().props.onChangeText(otherEndpoint); });
        await check();
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-chooser-verified')).not.toBeNull());
        // Checking saves nothing: the selected service changes only on "Use".
        expect(resolveSelectedAccountServiceEndpoint()).toEqual(before);

        await act(async () => {
            await screen!.findByTestId('settings-account-service-use')!.props.onPress();
        });
        await vi.waitFor(() => expect(resolveSelectedAccountServiceEndpoint()).toMatchObject({
            url: otherEndpoint,
            serverIdentityId: 'srv_studio',
            displayName: 'Studio Accounts',
            source: 'user',
        }));
        // The previous service's sign-in stays on this device.
        expect(await TokenStorage.accountDirectoryAuthCredentials.get({
            endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId,
        })).toEqual({ token: fixture.directoryToken });
    });

    it('shows who is signed in, from the account service', async () => {
        screen = await renderScreen(<AccountServiceSettingsSection />);
        const identity = () => screen!.findAll((node) => node.props?.testID === 'settings-account-service-identity' && 'title' in node.props)[0];
        await vi.waitFor(() => expect(identity()?.props.title).toBe('Ada Lovelace'));
        expect(identity()?.props.subtitle).toContain('@ada');
    });

    it('restores the account name and linked Homes on return from a signed-out service', async () => {
        const selected = resolveSelectedAccountServiceEndpoint();
        const other = { url: 'https://other-accounts.test', serverIdentityId: 'srv_other_accounts', source: 'user' as const };
        boundary.request.mockImplementation((endpoint: string, path: string, init?: RequestInit) => {
            if (endpoint === other.url && path === '/v1/features') {
                return Response.json(createRootLayoutFeaturesResponse({
                    capabilities: {
                        serverIdentity: { serverIdentityId: other.serverIdentityId },
                        server: { canonicalServerUrl: other.url },
                        accountDirectory: fixture.service.capability,
                        auth: { keyChallenge: { v2: true } },
                    },
                }));
            }
            return fixture.request(endpoint, path, init);
        });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        const expectSignedInDirectory = () => {
            const identity = screen!.findAll((node) => node.props?.testID === 'settings-account-service-identity' && 'title' in node.props)[0];
            expect(identity?.props.title).toBe(fixture.state.me.displayName);
            expect(screen!.findByTestId('settings-account-service-home-srv_home_b')).not.toBeNull();
        };
        await vi.waitFor(expectSignedInDirectory);

        await act(async () => { await setAccountServiceEndpoint(other); });
        await vi.waitFor(() => expect(screen!.findByTestId('settings-account-service-method-key_challenge-login-keyed')).not.toBeNull());
        expect(screen.findByTestId('settings-account-service-identity')).toBeNull();
        expect(screen.findByTestId('settings-account-service-home-srv_home_b')).toBeNull();

        await act(async () => { await setAccountServiceEndpoint(selected); });
        await vi.waitFor(expectSignedInDirectory);
    });

    it('keeps showing who is signed in when the service cannot be reached, and says the Homes could not be read', async () => {
        boundary.request.mockImplementation(async (requestEndpoint: string, path: string, init?: RequestInit) => {
            if (requestEndpoint === fixture.service.endpointUrl && path === '/v1/features') throw new TypeError('Failed to fetch');
            return fixture.request(requestEndpoint, path, init);
        });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-directory-unavailable')).not.toBeNull());

        expect(screen.findByTestId('settings-account-service-identity')).not.toBeNull();
        expect(screen.findByTestId('settings-account-service-notice')).toBeNull();
        expect(screen.findByTestId('settings-account-service-invitation')).toBeNull();
    });

    it('says that a service cannot be reached only to a person who uses one', async () => {
        const endpoint = { url: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId };
        await TokenStorage.accountDirectoryAuthCredentials.logout({ endpoint: endpoint.url, serverIdentityId: endpoint.serverIdentityId });
        boundary.request.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
        // The App's own preset; the Home in use names no sign-in service.
        await setAccountServiceEndpoint({ ...endpoint, source: 'default' });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-change-service')).not.toBeNull());
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-methods-loading')).toBeNull());
        expect(screen.findByTestId('settings-account-service-notice')).toBeNull();

        await act(async () => { await setAccountServiceEndpoint({ ...endpoint, source: 'user' }); });
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-notice')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('welcome.signInServiceUnavailableTitle'));
        boundary.request.mockImplementation(fixture.request);
        await act(async () => { screen!.findByTestId('settings-account-service-retry')!.props.onPress(); });
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-method-key_challenge-login-keyed')).not.toBeNull());
        expect(screen.findByTestId('settings-account-service-notice')).toBeNull();
    });

    it('shows ordinary Home settings when a private HTTP Home advertises self mode', async () => {
        const homeUrl = 'http://10.200.95.2:3005';
        const endpoint = { url: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId };
        await TokenStorage.accountDirectoryAuthCredentials.logout({ endpoint: endpoint.url, serverIdentityId: endpoint.serverIdentityId });
        await setAccountServiceEndpoint({ ...endpoint, source: 'default' });
        const profile = await upsertServerProfile({ serverUrl: homeUrl, name: 'Local Home' });
        await setActiveServerId(profile.id);
        boundary.request.mockImplementation(async (origin: string, path: string) => {
            if (origin === homeUrl && path === '/v1/features') {
                return Response.json({
                    ...createRootLayoutFeaturesResponse({ capabilities: {
                        serverIdentity: { serverIdentityId: 'srv_local_home' },
                        server: { canonicalServerUrl: homeUrl },
                    } }),
                    signInService: { v: 1, mode: 'self' },
                });
            }
            throw new TypeError('Failed to fetch');
        });

        const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
        await loadSyncSingletonForTests();
        const { WorkspaceRouteBody: AccountSettingsPage } = await import('@/app/(app)/settings/account');
        screen = await renderScreen(<ListPresentationProvider value="page"><AccountSettingsPage /></ListPresentationProvider>);
        await vi.waitFor(() => expect(readKnownServerFeaturesSnapshot({ serverId: resolveServerProfileScopeId(profile) }))
            .toMatchObject({ status: 'ready', features: { signInService: { mode: 'self' } } }));
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-methods-loading')).toBeNull());
        expect(Boolean(screen.findByTestId('settings-account-service-notice'))).toBe(false);
        expect(Boolean(screen.findByTestId('settings-account-service-retry'))).toBe(false);
        expect(screen.findByTestId('settings-account-service-change-service')).not.toBeNull();
    });

    it('keeps checking a slow service instead of calling it unreachable', async () => {
        await TokenStorage.accountDirectoryAuthCredentials.logout({
            endpoint: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId,
        });
        boundary.request.mockImplementation(async (requestEndpoint: string, path: string, init?: RequestInit) => {
            if (requestEndpoint === fixture.service.endpointUrl && path === '/v1/features') {
                await new Promise((resolve) => setTimeout(resolve, 1_500));
            }
            return fixture.request(requestEndpoint, path, init);
        });
        screen = await renderScreen(<AccountServiceSettingsSection />);

        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_100)); });
        expect(screen.findByTestId('settings-account-service-notice')).toBeNull();
        expect(screen.findByTestId('settings-account-service-methods-loading')).not.toBeNull();

        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-method-key_challenge-login-keyed')).not.toBeNull());
        expect(screen.findByTestId('settings-account-service-notice')).toBeNull();
    });

    it('names a service that presents no name after the Home it is, never by its address', async () => {
        await adoptHomeProfile({ descriptor: {
            ...fixture.home.connectionDescriptor,
            homeServerIdentityId: fixture.service.serverIdentityId,
            canonicalServerUrl: fixture.service.endpointUrl,
            endpoints: [{ kind: 'https', url: fixture.service.endpointUrl }],
        }, source: 'account-directory', suggestedName: 'Studio', preserveUserLabel: false });
        // A name saved from the address alone is not a name.
        await setAccountServiceEndpoint({ url: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId,
            displayName: 'directory.test', source: 'user' });

        screen = await renderScreen(<ListPresentationProvider value="page"><AccountServiceSettingsSection /></ListPresentationProvider>);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-identity')).not.toBeNull());

        const text = screen.getTextContent();
        expect(text).toContain('Studio');
        expect(text).not.toContain('directory.test');
    });

    it('titles a signed-in account with no name by how it signed in, marked by the service', async () => {
        fixture.state.me = { ...fixture.state.me, displayName: null, avatar: null, linkedAuthenticationMethods: [] };
        screen = await renderScreen(<AccountServiceSettingsSection />);
        const identity = () => screen!.findAll((node) => node.props?.testID === 'settings-account-service-identity' && 'title' in node.props)[0];
        await vi.waitFor(() => expect(identity()?.props.title).toBe(t('settingsAccount.accountServiceSignedIn')));

        expect(identity()?.props.title).toBe(t('settingsAccount.accountServiceSignedIn'));
        expect(screen.findAllByType(Avatar)).toHaveLength(0);
    });

    it('says why a Home other devices cannot reach cannot be linked, instead of a Link that does nothing', async () => {
        const unreachableUrl = 'https://home-c.test';
        await upsertServerProfile({ serverUrl: unreachableUrl, name: 'home-c.test' });
        await setServerProfileIdentityForUrl(unreachableUrl, 'srv_home_c');
        await TokenStorage.setCredentialsForServerUrl(unreachableUrl, { serverId: 'srv_home_c' }, { token: fixture.token });

        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-local-home-srv_home_c')).not.toBeNull());

        expect(screen.findByTestId('settings-account-service-local-home-srv_home_c-link')).toBeNull();
        expect(screen.findByTestId('settings-account-service-local-home-srv_home_c-unreachable')).not.toBeNull();
        await TokenStorage.removeCredentialsForServerUrl(unreachableUrl, { serverId: 'srv_home_c' });
    });

    it('speaks of a self-hosted service by its own name, saying Happier Cloud only for that choice', async () => {
        await setAccountServiceEndpoint({ url: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId,
            displayName: 'Acme Accounts', source: 'user' });
        screen = await renderScreen(<ListPresentationProvider value="page"><AccountServiceSettingsSection /></ListPresentationProvider>);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-identity')).not.toBeNull());
        await act(async () => {
            await screen!.findByTestId('settings-account-service-change-service')!.props.onPress();
        });

        const text = screen.getTextContent();
        expect(text).toContain('Acme Accounts');
        expect(screen.findByTestId('settings-account-service-chooser')).not.toBeNull();
        expect(text).not.toMatch(/Happier account/);
    });

    it('reminds about a new account-service recovery key under that service, never under the Home', async () => {
        await setAccountServiceEndpoint({ url: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId,
            displayName: 'Acme Accounts', source: 'user' });
        const service = { kind: 'account_service' as const, serverIdentityId: fixture.service.serverIdentityId };
        const home = { serverUrl: fixture.home.canonicalServerUrl, serverId: fixture.home.homeServerIdentityId };
        await TokenStorage.setRecoveryKeyReminderDismissed(true, home);
        await TokenStorage.setRecoveryKeyReminderDismissed(false, service);
        screen = await renderScreen(<AccountServiceSettingsSection />);
        const reminder = () => screen!.findAll((node) => node.props?.testID === 'settings-account-service-recovery-key' && 'title' in node.props)[0];
        await vi.waitFor(() => expect(reminder()).toBeDefined());
        expect(reminder()!.props.title).toContain('Acme Accounts');
        // True for every way of signing in, also without a password.
        expect(reminder()!.props.subtitle).not.toMatch(/password/i);

        await act(async () => {
            await screen!.findByTestId('settings-account-service-recovery-key-dismiss')!.props.onPress();
        });
        await vi.waitFor(() => expect(reminder()).toBeUndefined());
        await expect(TokenStorage.getRecoveryKeyReminderPending(service)).resolves.toBe(false);
        await expect(TokenStorage.getRecoveryKeyReminderDismissed(home)).resolves.toBe(true);
    });

    it('titles the reminder "Recovery key" while the service has no name', async () => {
        await setAccountServiceEndpoint({ url: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId, source: 'user' });
        await TokenStorage.setRecoveryKeyReminderDismissed(false, { kind: 'account_service', serverIdentityId: fixture.service.serverIdentityId });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        const reminder = () => screen!.findAll((node) => node.props?.testID === 'settings-account-service-recovery-key' && 'title' in node.props)[0];
        await vi.waitFor(() => expect(reminder()).toBeDefined());
        expect(reminder()!.props.title).toBe(t('settingsAccount.secretKey'));
    });

    it('shows an encrypted service account key only after its password unlocks it, from the account menu', async () => {
        fixture.state.me = { ...fixture.state.me, recoveryKey: 'password_unlock' };
        screen = await renderScreen(<AccountServiceSettingsSection />);
        const viewKey = () => screen!.findAllByType(ItemRowActions)
            .flatMap((node) => node.props.actions as ReadonlyArray<{ id: string; onPress?: () => void }>)
            .find((action) => action.id === 'settings-account-service-view-recovery-key');
        await vi.waitFor(() => expect(viewKey()).toBeDefined());

        await act(async () => { viewKey()!.onPress!(); });
        // Masked in place; revealing it asks for the service account's password (never the Home key).
        expect(screen.findByTestId('settings-account-service-recovery-key-row-reveal')).not.toBeNull();
        expect(screen.findByTestId('settings-account-service-recovery-key-row-unavailable')).toBeNull();
        vi.mocked(Modal.show).mockClear();
        await screen.pressByTestIdAsync('settings-account-service-recovery-key-row-reveal');
        expect(vi.mocked(Modal.show)).toHaveBeenCalledTimes(1);
    });

    it('opens the recovery key with the configured service certificate for both password requests', async () => {
        onTestFinished(installWebLockManagerMock().restore);
        vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
        vi.stubGlobal('isTauri', true);
        const browser = new JSDOM('');
        onTestFinished(() => browser.window.close());
        vi.stubGlobal('document', browser.window.document);
        if (typeof window === 'undefined') vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
        const runtime = window as unknown as { __HAPPIER_WEB_RUNTIME_CONFIG__?: unknown };
        runtime.__HAPPIER_WEB_RUNTIME_CONFIG__ = { organizationPolicyJson: JSON.stringify({
            schemaVersion: 4, organization: 'Example Co',
            accountService: { url: fixture.service.endpointUrl, locked: true,
                clientCertificate: { reference: 'service-grant', locked: true } },
        }) };
        onTestFinished(() => { delete runtime.__HAPPIER_WEB_RUNTIME_CONFIG__; });
        expect(await TokenStorage.accountDirectoryAuthCredentials.set({
            endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId,
        }, { token: fixture.directoryToken })).toBe(true);
        fixture.state.me = { ...fixture.state.me, recoveryKey: 'password_unlock' };
        const secret = new Uint8Array(32).fill(29);
        const password = 'right password value';
        const material = await preparePasswordCredentialMaterialV1({ password, secret });
        const requests: string[] = [];
        boundary.request.mockImplementation(async (origin: string, path: string, init?: RequestInit) => {
            const admitted = origin === 'http://127.0.0.1:49151'
                && new Headers(init?.headers).get('x-happier-home-client-certificate-admission') === 'service-grant';
            if (path === NATIVE_AUTH_EMAIL_PRELOGIN_PATH_V1 || path === NATIVE_AUTH_EMAIL_UNLOCK_PATH_V1) {
                if (!admitted) throw new TypeError('Service requires its client certificate');
                requests.push(path);
                return path === NATIVE_AUTH_EMAIL_PRELOGIN_PATH_V1
                    ? Response.json({ v: 1, kind: 'e2ee_password_unlock', kdf: material.envelope.kdf })
                    : Response.json({ envelope: material.envelope, expectedAccountId: 'account-a',
                        challenge: keyChallengeV2Fixture({ challengeId: 'service-recovery', nonce: 'service-nonce' }),
                    });
            }
            return fixture.request(admitted ? fixture.service.endpointUrl : origin, path, init);
        });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        const viewKey = await vi.waitFor(() => {
            const action = screen!.findAllByType(ItemRowActions)
                .flatMap(node => node.props.actions as ReadonlyArray<{ id: string; onPress?: () => void }>)
                .find(item => item.id === 'settings-account-service-view-recovery-key');
            expect(action?.onPress).toBeDefined();
            return action!.onPress!;
        });
        await act(async () => { viewKey(); });
        vi.mocked(Modal.show).mockClear();
        await screen.pressByTestIdAsync('settings-account-service-recovery-key-row-reveal');
        const modal = vi.mocked(Modal.show).mock.calls[0]?.[0];
        const props = modal?.props as React.ComponentProps<typeof RecoveryKeyUnlockModal>;
        await expect(recoverPasswordEnvelopeSecret({
            email: 'person@example.test', password, request: props.request, readAddress: props.readAddress,
        })).resolves.toEqual(secret);
        expect(requests).toEqual([NATIVE_AUTH_EMAIL_PRELOGIN_PATH_V1, NATIVE_AUTH_EMAIL_UNLOCK_PATH_V1]);
    });

    it('says why a key-only service account has no key to unlock here, with no action', async () => {
        fixture.state.me = { ...fixture.state.me, recoveryKey: 'key_only' };
        screen = await renderScreen(<AccountServiceSettingsSection />);
        const viewKey = () => screen!.findAllByType(ItemRowActions)
            .flatMap((node) => node.props.actions as ReadonlyArray<{ id: string; onPress?: () => void }>)
            .find((action) => action.id === 'settings-account-service-view-recovery-key');
        await vi.waitFor(() => expect(viewKey()).toBeDefined());

        await act(async () => { viewKey()!.onPress!(); });
        expect(screen.findByTestId('settings-account-service-recovery-key-row-unavailable')).not.toBeNull();
        expect(screen.findByTestId('settings-account-service-recovery-key-row-reveal')).toBeNull();
    });

    it('offers no recovery key for a plain service account', async () => {
        fixture.state.me = { ...fixture.state.me, recoveryKey: 'none' };
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-identity')).not.toBeNull());
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
        const actions = screen.findAllByType(ItemRowActions)
            .flatMap((node) => node.props.actions as ReadonlyArray<{ id: string }>);
        expect(actions.some((action) => action.id === 'settings-account-service-disconnect')).toBe(true);
        expect(actions.some((action) => action.id === 'settings-account-service-view-recovery-key')).toBe(false);
    });

    it('does not tell someone to link a Home when the only Home here cannot be linked', async () => {
        fixture.state.homes = [];
        fixture.state.preferredHomeServerIdentityId = null;
        const unreachableUrl = 'https://home-c.test';
        await upsertServerProfile({ serverUrl: unreachableUrl, name: 'home-c.test' });
        await setServerProfileIdentityForUrl(unreachableUrl, 'srv_home_c');
        await TokenStorage.setCredentialsForServerUrl(unreachableUrl, { serverId: 'srv_home_c' }, { token: fixture.token });

        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-local-home-srv_home_c-unreachable')).not.toBeNull());
        // Once the Homes are read (the refresh control settles), the section is in its empty state.
        await vi.waitFor(() => expect(fixture.state.calls.some(({ path }) => path === '/v1/account-directory/homes')).toBe(true));
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
        expect(screen.findByTestId('settings-account-service-directory-unavailable')).toBeNull();

        // The Home's own row says why; an empty state asking to link a Home would contradict it.
        expect(screen.findByTestId('settings-account-service-directory-empty')).toBeNull();
        await TokenStorage.removeCredentialsForServerUrl(unreachableUrl, { serverId: 'srv_home_c' });
    });

    it('keeps the empty state that invites linking when a Home here can be linked', async () => {
        fixture.state.homes = [];
        fixture.state.preferredHomeServerIdentityId = null;
        const homeC = { ...fixture.home.connectionDescriptor, homeServerIdentityId: 'srv_home_c',
            canonicalServerUrl: 'https://home-c.test', endpoints: [{ kind: 'https' as const, url: 'https://home-c.test' }] };
        const profile = await adoptHomeProfile({ descriptor: homeC, source: 'account-directory' });
        await TokenStorage.setCredentialsForServerUrl(profile.serverUrl, { serverId: 'srv_home_c' }, { token: fixture.token });

        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-local-home-srv_home_c-link')).not.toBeNull());

        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-directory-empty')).not.toBeNull());
        await TokenStorage.removeCredentialsForServerUrl(profile.serverUrl, { serverId: 'srv_home_c' });
    });

    it('shows a failed link on the row of the Home it was for, with its next step', async () => {
        const homeC = { ...fixture.home.connectionDescriptor, homeServerIdentityId: 'srv_home_c',
            canonicalServerUrl: 'https://home-c.test', endpoints: [{ kind: 'https' as const, url: 'https://home-c.test' }] };
        const profile = await adoptHomeProfile({ descriptor: homeC, source: 'account-directory' });
        await TokenStorage.setCredentialsForServerUrl(profile.serverUrl, { serverId: 'srv_home_c' }, { token: fixture.token });

        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-local-home-srv_home_c-link')).not.toBeNull());
        await act(async () => {
            await screen!.findByTestId('settings-account-service-local-home-srv_home_c-link')!.props.onPress();
        });

        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-material-srv_home_c')).not.toBeNull());
        await TokenStorage.removeCredentialsForServerUrl(profile.serverUrl, { serverId: 'srv_home_c' });
    });

    it('retries the failed Home link at its own address after starting another Home link', async () => {
        const originalFocus = getActiveServerSnapshot().serverId;
        fixture.state.homes = [];
        fixture.state.preferredHomeServerIdentityId = null;
        const homes = ['a', 'b'].map((suffix) => ({
            ...fixture.home,
            preferred: false,
            homeServerIdentityId: `srv_home_${suffix}`,
            canonicalServerUrl: `https://home-${suffix}.test`,
        })).map((home) => ({
            ...home,
            connectionDescriptor: {
                ...home.connectionDescriptor,
                homeServerIdentityId: home.homeServerIdentityId,
                canonicalServerUrl: home.canonicalServerUrl,
                endpoints: [{ kind: 'https' as const, url: home.canonicalServerUrl }],
            },
        }));
        for (const home of homes) {
            await adoptHomeProfile({ descriptor: home.connectionDescriptor, source: 'account-directory' });
            await TokenStorage.setCredentialsForServerUrl(home.canonicalServerUrl, { serverId: home.homeServerIdentityId }, { token: fixture.token });
            onTestFinished(async () => { await TokenStorage.removeCredentialsForServerUrl(home.canonicalServerUrl, { serverId: home.homeServerIdentityId }); });
        }

        const writes: string[] = [];
        boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
            const home = homes.find((candidate) => candidate.canonicalServerUrl === endpoint);
            if (home && (path === '/v1/features' || path === '/v1/features/authenticated')) {
                return Response.json({
                    ...createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: home.homeServerIdentityId } } }),
                    homeConnectionDescriptor: home.connectionDescriptor,
                });
            }
            if (home && path === `/v1/account/directory-links/${fixture.service.serverIdentityId}`) {
                const retrying = writes.includes(endpoint);
                writes.push(endpoint);
                if (!retrying) return Response.json({ error: 'directory_unavailable' }, { status: 503 });
                return Response.json({
                    v: 1, issuerServerIdentityId: fixture.service.serverIdentityId, issuerSubjectId: fixture.state.me.accountId,
                    issuerSigningKeyId: fixture.service.capability.homeLoginAssertion.keyId,
                    issuerSigningPublicKeyBase64Url: fixture.service.capability.homeLoginAssertion.publicKeyBase64Url,
                });
            }
            const linked = homes.find((candidate) => path === buildAccountDirectoryHomeHttpPathV1(candidate.homeServerIdentityId));
            if (linked && init?.method === 'PUT') {
                fixture.state.homes.push(linked);
                return Response.json(toAccountDirectoryHomeWire(linked));
            }
            return fixture.request(endpoint, path, init);
        });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        const retryButton = (id: string) => screen!.findByTestId(`settings-account-service-material-${id}`)
            ?.findAll((node) => node.props.testID === 'account-service-continuation-failure-action'
                && typeof node.props.onPress === 'function')[0];
        for (const home of homes) {
            const link = `settings-account-service-local-home-${home.homeServerIdentityId}-link`;
            await vi.waitFor(() => expect(screen!.findByTestId(link)).not.toBeNull());
            await screen.pressByTestIdAsync(link);
            await vi.waitFor(() => expect(retryButton(home.homeServerIdentityId)).toBeDefined());
        }
        expect(writes).toEqual(homes.map((home) => home.canonicalServerUrl));
        for (const home of homes) {
            await act(async () => { await retryButton(home.homeServerIdentityId)!.props.onPress(); });
            expect(fixture.state.homes.map(({ homeServerIdentityId }) => homeServerIdentityId)).toContain(home.homeServerIdentityId);
        }
        expect(writes).toEqual([...homes, ...homes].map((home) => home.canonicalServerUrl));
        expect(getActiveServerSnapshot().serverId).toBe(originalFocus);
    });

    it.each(['existing', 'tauri'] as const)('offers the advertised ways in, the first OAuth sign-in first, and opens the provider on %s', async (host) => {
        await TokenStorage.accountDirectoryAuthCredentials.logout({
            endpoint: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId,
        });
        const openURL = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
        if (host === 'tauri') {
            onTestFinished(installWebLockManagerMock().restore);
            vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
            vi.stubGlobal('HTMLElement', class {});
            vi.stubGlobal('window', { location: { assign: openURL } });
        }
        boundary.request.mockImplementation(async (requestEndpoint: string, path: string, init?: RequestInit) => {
            if (path === '/v1/auth/entry') {
                return new Response(JSON.stringify({
                    v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
                    actions: [
                        { kind: 'authenticate', methodId: 'key_challenge', action: 'login', mode: 'keyed', origin: 'home', presentation: { displayName: 'Account key' } },
                        { kind: 'authenticate', methodId: 'github', action: 'login', mode: 'keyless', origin: 'home', presentation: { displayName: 'GitHub' } },
                        { kind: 'authenticate', methodId: 'key_challenge', action: 'provision', mode: 'keyed', origin: 'home', presentation: { displayName: 'Account key' } },
                    ],
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            if (path.startsWith('/v1/auth/external/github/params')) {
                return new Response(JSON.stringify({
                    url: 'https://github.com/login/oauth/authorize?client_id=happier',
                    purpose: 'account_directory', credentialTarget: 'account_directory',
                    endpointUrl: fixture.service.endpointUrl, endpointServerIdentityId: fixture.service.serverIdentityId,
                    canonicalServerUrl: fixture.service.canonicalServerUrl,
                    expiresAt: new Date(Date.now() + 600_000).toISOString(),
                    ...(host === 'tauri' ? { desktopAttemptId: 'settings-attempt' } : {}),
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            return fixture.request(requestEndpoint, path, init);
        });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-method-github-login-keyless')).not.toBeNull());

        // The invitation stays; its sign-in band holds the service's own ways in.
        expect(screen.findByTestId('settings-account-service-invitation')).not.toBeNull();
        const button = (testID: string) => screen!.findAll((node) => node.props?.testID === testID && 'display' in node.props)[0];
        expect(button('settings-account-service-method-github-login-keyless')?.props.display).toBe('default');
        expect(button('settings-account-service-method-key_challenge-login-keyed')?.props.display).toBe('secondary');
        expect(screen.findByTestId('settings-account-service-method-key_challenge-provision-keyed')).not.toBeNull();

        await screen.pressByTestIdAsync('settings-account-service-method-github-login-keyless');
        if (host === 'tauri') {
            await vi.waitFor(() => expect(boundary.request.mock.calls.some(([, path]) =>
                String(path).startsWith('/v1/auth/external/github/params?') && String(path).includes('desktopCallbackScheme=happier'))).toBe(true));
            await vi.waitFor(() => expect(screen?.findByTestId('oauth-browser-wait-title')).toBeTruthy());
            const target = { endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId };
            expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toMatchObject({ desktopAttemptId: 'settings-attempt' });
            await screen.pressByTestIdAsync('oauth-browser-wait-back');
            expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
            expect(screen.findByTestId('settings-account-service-method-github-login-keyless')).toBeTruthy();
        } else {
            await vi.waitFor(() => expect(openURL).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?client_id=happier'));
        }
        expect(router.push).not.toHaveBeenCalled();
        openURL.mockRestore();
    });

    it.each(['disconnected', 'expired'] as const)('signs in with email and password inline when %s', async (state) => {
        if (state === 'expired') fixture.state.directoryStatus = 401;
        else await TokenStorage.accountDirectoryAuthCredentials.logout({
            endpoint: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId,
        });
        const passwordRequests: Array<{ path: string; body: unknown }> = [];
        const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
        boundary.request.mockImplementation(async (requestEndpoint: string, path: string, init?: RequestInit) => {
            if (path === '/v1/auth/entry') {
                return json({
                    v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
                    actions: [
                        { kind: 'authenticate', methodId: 'key_challenge', action: 'login', mode: 'keyed', origin: 'home', presentation: { displayName: 'Account key' } },
                        ...(state === 'expired' ? [{ kind: 'authenticate', methodId: 'github', action: 'login', mode: 'keyless', origin: 'home', presentation: { displayName: 'GitHub' } }] : []),
                        { kind: 'authenticate', methodId: 'email_password', action: 'login', mode: 'either', origin: 'home', passwordReset: 'email', presentation: { displayName: 'Email and password' } },
                        { kind: 'authenticate', methodId: 'email_password', action: 'provision', mode: 'keyless', origin: 'home', presentation: { displayName: 'Email and password' } },
                    ],
                });
            }
            if (path.startsWith('/v1/auth/email/') || path.startsWith('/v1/auth/password/')) {
                const body = init?.body ? JSON.parse(String(init.body)) : null;
                passwordRequests.push({ path, body });
                if (path === '/v1/auth/email/prelogin') return json({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } });
                if (path === '/v1/auth/email/login') {
                    if (body?.authKey !== await derivePasswordAuthenticationKey('correct password with spaces', { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" })) {
                        return json({ error: 'authentication_failed' }, 401);
                    }
                    fixture.state.directoryStatus = 200;
                    return json({ token: fixture.directoryToken });
                }
                return json({ accepted: true });
            }
            return fixture.request(requestEndpoint, path, init);
        });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        if (state === 'expired') {
            await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-expired')).not.toBeNull());
            expect(screen.findByTestId('settings-account-service-method-github-login-keyless')).not.toBeNull();
        }
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-method-email_password-login-either')).not.toBeNull());
        const button = (testID: string) => screen!.findAll((node) => node.props?.testID === testID && 'display' in node.props)[0];
        const primary = state === 'expired' ? 'github-login-keyless' : 'email_password-login-either';
        expect(button(`settings-account-service-method-${primary}`)?.props.display).toBe('default');
        expect(screen.findByTestId('settings-account-service-method-email_password-provision-keyless')).not.toBeNull();

        await act(async () => {
            await screen!.findByTestId('settings-account-service-method-email_password-login-either')!.props.onPress();
        });
        expect(screen.findByTestId('settings-account-service-methods')).toBeNull();
        expect(screen.findByTestId('account-service-password-forgot')).not.toBeNull();
        await act(async () => {
            screen!.findByTestId('account-service-password-email')!.props.onChangeText('person@example.test');
        });
        const passwordInput = () => screen!.findAll((node) => node.props?.testID === 'account-service-password-password' && typeof node.props.onChangeText === 'function')[0]!;
        await act(async () => { passwordInput().props.onChangeText('wrong password with spaces'); });
        await act(async () => { await passwordInput().props.onSubmitEditing?.(); });
        await vi.waitFor(() => expect(screen?.findAll((node) => node.props?.testID === 'account-service-password-password' && node.props.error)).not.toHaveLength(0));
        expect(await TokenStorage.accountDirectoryAuthCredentials.get({ endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId }))
            .toEqual(state === 'expired' ? { token: fixture.directoryToken } : null);

        await act(async () => { passwordInput().props.onChangeText('correct password with spaces'); });
        await act(async () => { await passwordInput().props.onSubmitEditing?.(); });
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-identity')).not.toBeNull());
        expect(passwordRequests.filter(({ path }) => path === '/v1/auth/email/login').at(-1)?.body).toMatchObject({
            email: 'person@example.test', credentialTarget: 'account_directory',
        });
        expect(await TokenStorage.accountDirectoryAuthCredentials.get({ endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId }))
            .toEqual({ token: fixture.directoryToken });
        expect(router.push).not.toHaveBeenCalled();
        expect(boundary.request.mock.calls.some(([, path]) => String(path).startsWith('/v1/auth/external/github/'))).toBe(false);
    });

    it('creates an account by proving the mailbox first, with a link marked for this service', async () => {
        await TokenStorage.accountDirectoryAuthCredentials.logout({
            endpoint: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId,
        });
        const verifyRequests: unknown[] = [];
        const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
        boundary.request.mockImplementation(async (requestEndpoint: string, path: string, init?: RequestInit) => {
            if (path === '/v1/auth/entry') {
                return json({
                    v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
                    actions: [
                        // No mailed reset here: "Forgot password?" must not be offered.
                        { kind: 'authenticate', methodId: 'email_password', action: 'login', mode: 'either', origin: 'home', presentation: { displayName: 'Email and password' } },
                        { kind: 'authenticate', methodId: 'email_password', action: 'provision', mode: 'keyless', origin: 'home', presentation: { displayName: 'Email and password' } },
                    ],
                });
            }
            if (path === '/v1/auth/email/verify/request') {
                verifyRequests.push(JSON.parse(String(init?.body)));
                return json({ accepted: true });
            }
            return fixture.request(requestEndpoint, path, init);
        });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-method-email_password-provision-keyless')).not.toBeNull());
        await act(async () => {
            await screen!.findByTestId('settings-account-service-method-email_password-login-either')!.props.onPress();
        });
        expect(screen.findByTestId('account-service-password-forgot')).toBeNull();
        await act(async () => { screen!.findByTestId('account-service-password-cancel')!.props.onPress(); });

        await act(async () => {
            await screen!.findByTestId('settings-account-service-method-email_password-provision-keyless')!.props.onPress();
        });
        expect(screen.findByTestId('account-service-password-create')).not.toBeNull();
        await act(async () => {
            screen!.findByTestId('account-service-password-email')!.props.onChangeText('New.Person@Example.test');
        });
        await act(async () => { await screen!.findByTestId('account-service-password-email')!.props.onSubmitEditing(); });
        await vi.waitFor(() => expect(screen?.findByTestId('account-service-password-create-sent')).not.toBeNull());
        expect(verifyRequests).toEqual([{ v: 1, email: 'new.person@example.test', purpose: 'account_service' }]);
    });

    it('routes generic Account Service authentication through the non-focusing refresh intent', async () => {
        await TokenStorage.accountDirectoryAuthCredentials.logout({
            endpoint: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId,
        });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-method-key_challenge-login-keyed')).not.toBeNull());

        await act(async () => {
            await screen!.findByTestId('settings-account-service-method-key_challenge-login-keyed')!.props.onPress();
        });

        expect(router.push).toHaveBeenLastCalledWith(expect.objectContaining({ params: expect.objectContaining({
            accountServiceIdentity: fixture.service.serverIdentityId,
            accountIntent: JSON.stringify({ kind: 'refresh' }),
        }) }));
    });

    it('shows the generated key before refreshing an Account Service without Homes and accepts the saved key after disconnect', async () => {
        const { service, state } = fixture;
        const target = { endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId };
        await TokenStorage.accountDirectoryAuthCredentials.logout(target);
        state.homes = [];
        state.preferredHomeServerIdentityId = null;
        state.me = { ...state.me, encryptionMode: 'e2ee', recoveryKey: 'key_only' };
        const enrollment = createDirectoryEnrollmentFixture(service.serverIdentityId, state.me.accountId, fixture.directoryToken);
        let registeredPublicKey: string | undefined;
        boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
            if (path === '/v1/auth/entry') return Response.json({
                v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
                actions: [
                    { kind: 'authenticate', methodId: 'key_challenge', action: 'login', mode: 'keyed', origin: 'home', presentation: { displayName: 'Account key' } },
                    { kind: 'authenticate', methodId: 'key_challenge', action: 'provision', mode: 'keyed', origin: 'home', presentation: { displayName: 'Account key' } },
                ],
            });
            if (path === '/v1/auth/account-directory/challenge') return Response.json(keyChallengeV2Fixture({
                challengeId: 'directory-challenge', nonce: 'nonce',
                audience: { origin: service.canonicalServerUrl, serverIdentityId: service.serverIdentityId },
            }));
            if (path === '/v1/auth/account-directory') {
                const { proofSuite, publicKey } = JSON.parse(String(init?.body));
                if (proofSuite !== 'ed25519' || (registeredPublicKey && publicKey !== registeredPublicKey)) {
                    return Response.json({ error: 'Invalid signature' }, { status: 401 });
                }
                registeredPublicKey = publicKey;
                enrollment.created(publicKey);
                return Response.json({ token: fixture.directoryToken });
            }
            if (path === '/v1/account/encryption' && init?.method === 'PATCH') return enrollment.request(init);
            return fixture.request(endpoint, path, init);
        });
        const backupModals = () => vi.mocked(Modal.show).mock.calls
            .map(([config]) => config)
            .filter(({ component }) => component === SecretKeyBackupModal);
        vi.mocked(Modal.show).mockClear();

        const openFromSettings = async (action: 'provision' | 'login') => {
            const testId = `settings-account-service-method-key_challenge-${action}-keyed`;
            await vi.waitFor(() => expect(screen!.findByTestId(testId)).not.toBeNull());
            await screen!.pressByTestIdAsync(testId);
            const { params } = vi.mocked(router.push).mock.lastCall![0] as AuthenticatedAccountEntryHref;
            await screen!.unmount();
            screen = await renderScreen(<AuthenticatedAccountEntryRouteSurface request={parseAuthenticatedAccountEntryRoute(params)!}
                routeParams={params} onExit={() => {}} />);
            const routeMethod = `account-service-auth-key_challenge-${action}-keyed`;
            await vi.waitFor(() => expect(screen!.findByTestId(routeMethod)).not.toBeNull());
            await screen.pressByTestIdAsync(routeMethod);
        };
        const connected = 'account-service-continuation-account_connected_no_homes';
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await openFromSettings('provision');
        await vi.waitFor(() => expect(backupModals().length === 1 || screen!.findByTestId(connected) !== null).toBe(true));
        expect(backupModals()).toHaveLength(1);
        expect(enrollment.read()).not.toBeNull();
        expect(screen.findByTestId(connected)).toBeNull();
        expect(state.calls.some(({ path }) => path === '/v1/account-directory/homes')).toBe(false);

        const backup = backupModals()[0];
        const props = backup.props as React.ComponentProps<typeof SecretKeyBackupModal>;
        const savedKey = formatRecoveryKeyForDisplay(props.secret);
        await act(async () => { await props.onSaved!(); });
        expect(await TokenStorage.getRecoveryKeyReminderDismissed({
            kind: 'account_service', serverIdentityId: service.serverIdentityId,
        })).toBe(true);
        await vi.waitFor(() => expect(screen!.findByTestId(connected)).not.toBeNull());

        await screen.unmount();
        screen = await renderScreen(<AccountServiceSettingsSection />);
        const disconnect = () => screen!.findAllByType(ItemRowActions)
            .flatMap(node => node.props.actions as ReadonlyArray<{ id: string; onPress?: () => void }>)
            .find(action => action.id === 'settings-account-service-disconnect')?.onPress;
        await vi.waitFor(() => expect(disconnect()).toBeDefined());
        await act(async () => { disconnect()!(); });
        await openFromSettings('login');
        await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', savedKey); });
        await screen.pressByTestIdAsync('restore-manual-submit');
        await vi.waitFor(() => expect(screen!.findByTestId(connected)).not.toBeNull());
        expect(backupModals()).toHaveLength(1);
    });

    it('automatically resumes a visible exact pending enrollment through the shared scheduler', async () => {
        const { service } = fixture;
        const input = { service,
            credentialTokenDigest: accountCredentialTokenDigest,
            session: new AccountDirectorySession({ endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId }, { capability: service.capability }),
            intent: { kind: 'enroll' as const, homeServerIdentityId: fixture.home.homeServerIdentityId },
        };
        expect(await completeAccountServicePostAuth(input)).toMatchObject({ kind: 'approval_required' });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-home-srv_home_b')).not.toBeNull());
        fixture.state.approval = 'approved';
        fixture.state.mode = 'e2ee';
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, ENROLLMENT_POLL_IDLE_DELAY_MS + 100)); });
        await vi.waitFor(() => expect(getPendingDirectoryHomeEnrollment()).toBeNull());
        expect(screen.findByTestId('settings-account-service-material-srv_home_b')).not.toBeNull();
        expect(await TokenStorage.getCredentialsForServerUrl(fixture.home.canonicalServerUrl, { serverId: fixture.home.homeServerIdentityId })).toEqual({ token: fixture.token });
        expect(fixture.state.calls.filter(({ path }) => path.includes('login-assertion'))).toHaveLength(1);
        expect(fixture.state.calls.find(({ path }) => path.includes('login-assertion'))?.endpoint).toBe(fixture.service.endpointUrl);
    });

    it.each([
        { actionId: 'set-preferred', status: 404, code: ACCOUNT_DIRECTORY_ERROR_CODES_V1.directoryUnavailable,
            message: 'settingsAccount.accountServicePreferredHomeMissing' },
        { actionId: 'remove', status: 401, code: ACCOUNT_DIRECTORY_ERROR_CODES_V1.invalidToken,
            message: 'settingsAccount.accountServiceReconnectDescription' },
        { actionId: 'remove', status: 503, code: ACCOUNT_DIRECTORY_ERROR_CODES_V1.directoryUnavailable,
            message: 'errors.scmOutcomeUnknown' },
    ] as const)('shows the Directory refusal for $actionId at status $status', async ({ actionId, status, code, message }) => {
        onTestFinished(() => {
            vi.mocked(Modal.confirm).mockClear();
            vi.mocked(Modal.alertAsync).mockClear();
        });
        fixture.state.preferredHomeServerIdentityId = null;
        fixture.state.homes = fixture.state.homes.map(home => ({ ...home, preferred: false }));
        boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
            const isMutation = actionId === 'set-preferred'
                ? path === ACCOUNT_DIRECTORY_PREFERRED_HOME_HTTP_PATH_V1 && init?.method === 'PATCH'
                : path === buildAccountDirectoryHomeHttpPathV1(fixture.home.homeServerIdentityId) && init?.method === 'DELETE';
            if (isMutation) return Response.json({ error: code }, { status });
            return fixture.request(endpoint, path, init);
        });
        if (actionId === 'remove') vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        screen = await renderScreen(<AccountServiceSettingsSection />);
        const rowId = 'settings-account-service-home-srv_home_b';
        await vi.waitFor(() => expect(screen?.findByTestId(rowId)).not.toBeNull());
        const rowAction = screen.findAllByType(ItemRowActions)
            .flatMap((node) => node.props.actions as ReadonlyArray<{ id: string; onPress?: () => void }>)
            .find((action) => action.id === `${rowId}-${actionId}`);
        if (!rowAction?.onPress) throw new Error('Expected the linked Home row action');
        await act(async () => { rowAction.onPress?.(); });
        await vi.waitFor(() => expect(Modal.alertAsync).toHaveBeenCalledWith(t('common.error'), t(message)));
    });

    it('asks for Home sign-in when the unlink credential is gone at confirmation', async () => {
        onTestFinished(() => {
            vi.mocked(Modal.confirm).mockClear();
            vi.mocked(Modal.alertAsync).mockClear();
        });
        const profile = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor, source: 'account-directory' });
        const scope = { serverId: fixture.home.homeServerIdentityId };
        await TokenStorage.setCredentialsForServerUrl(profile.serverUrl, scope, { token: fixture.token });
        vi.mocked(Modal.confirm).mockImplementationOnce(async () => {
            await TokenStorage.removeCredentialsForServerUrl(profile.serverUrl, scope);
            return true;
        });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-home-srv_home_b-link')).not.toBeNull());
        const unlink = screen.findAllByType(ItemRowActions)
            .flatMap(node => node.props.actions as ReadonlyArray<{ id: string; onPress?: () => void }>)
            .find(action => action.id === 'settings-account-service-home-srv_home_b-unlink');
        if (!unlink?.onPress) throw new Error('Expected the unlink action beside remove');
        await act(async () => { unlink.onPress?.(); });
        await vi.waitFor(() => expect(Modal.alertAsync).toHaveBeenCalledWith(
            t('common.error'), t('server.homes.signInAgainTitle', { name: fixture.home.label }),
        ));
        expect(boundary.request.mock.calls.some(([, path, init]) =>
            path.startsWith('/v1/account/directory-links/') && init?.method === 'DELETE')).toBe(false);
    });

    it('drops a late Home unlink refusal after Account Service sign-out', async () => {
        const profile = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor, source: 'account-directory' });
        await TokenStorage.setCredentialsForServerUrl(profile.serverUrl, { serverId: fixture.home.homeServerIdentityId }, { token: fixture.token });
        const started = createDeferred<void>();
        const refusal = createDeferred<Response>();
        boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
            if (path.startsWith('/v1/account/directory-links/') && init?.method === 'DELETE') {
                started.resolve();
                return refusal.promise;
            }
            return fixture.request(endpoint, path, init);
        });
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        vi.mocked(Modal.alertAsync).mockClear();
        onTestFinished(() => { vi.mocked(Modal.confirm).mockClear(); vi.mocked(Modal.alertAsync).mockClear(); });
        screen = await renderScreen(<AccountServiceSettingsSection />);
        const rowAction = (id: string) => screen!.findAllByType(ItemRowActions)
            .flatMap(node => node.props.actions as ReadonlyArray<{ id: string; onPress?: () => void }>)
            .find(action => action.id === id)?.onPress;
        const unlink = 'settings-account-service-home-srv_home_b-unlink';
        const signOut = 'settings-account-service-disconnect';
        try {
            await vi.waitFor(() => expect(rowAction(unlink)).toBeDefined());
            await act(async () => { rowAction(unlink)!(); await started.promise; });
            await act(async () => { rowAction(signOut)!(); });
            await vi.waitFor(() => expect(rowAction(signOut)).toBeUndefined());
        } finally {
            await act(async () => { refusal.resolve(Response.json({}, { status: 401 })); });
        }
        expect(Modal.alertAsync).not.toHaveBeenCalled();
    });

    it('stops delegated sign-in on the Home with that Home\'s own credential and no Account Service write', async () => {
        const homeB = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor, source: 'account-directory' });
        await TokenStorage.setCredentialsForServerUrl(homeB.serverUrl, { serverId: fixture.home.homeServerIdentityId }, { token: fixture.token });
        const linkRequests: Array<{ endpoint: string; path: string; init?: RequestInit }> = [];
        boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
            if (path.startsWith('/v1/account/directory-links/')) {
                linkRequests.push({ endpoint, path, init });
                return new Response(JSON.stringify({ v: 1, deleted: true, issuerServerIdentityId: fixture.service.serverIdentityId }), {
                    status: 200, headers: { 'Content-Type': 'application/json' },
                });
            }
            return fixture.request(endpoint, path, init);
        });
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-home-srv_home_b-link')).not.toBeNull());
        // The unlink action lives in the same row menu as remove/set-preferred, which compact rows
        // fold into the overflow popover, so reach it through the row's real action list.
        const homeRowActions = screen.findAllByType(ItemRowActions)
            .map((node) => node.props.actions as ReadonlyArray<{ id: string; destructive?: boolean; onPress?: () => void }>)
            .find((actions) => actions.some((action) => action.id === 'settings-account-service-home-srv_home_b-remove'));
        const unlink = homeRowActions?.find((action) => action.id === 'settings-account-service-home-srv_home_b-unlink');
        expect(unlink).toMatchObject({ destructive: true });
        if (!unlink?.onPress) throw new Error('Expected the unlink action beside remove');

        await act(async () => { unlink.onPress!(); });

        await vi.waitFor(() => expect(linkRequests).toHaveLength(1));
        expect(linkRequests[0]).toMatchObject({
            endpoint: fixture.home.canonicalServerUrl,
            path: `/v1/account/directory-links/${fixture.service.serverIdentityId}`,
        });
        expect(linkRequests[0]?.init?.method).toBe('DELETE');
        expect(fixture.state.calls.filter(({ init }) => init?.method === 'DELETE')).toHaveLength(0);
        expect(Modal.confirm).toHaveBeenCalledOnce();
    });

    it('reauthenticates the retained enrollment intent instead of changing it to automatic entry', async () => {
        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-home-srv_home_b-enroll')).not.toBeNull());
        fixture.state.loginAssertionStatus = 401;
        await act(async () => { await screen!.findByTestId('settings-account-service-home-srv_home_b-enroll')!.props.onPress(); });
        await vi.waitFor(() => expect(screen?.findByTestId('account-service-continuation-failure-action')).not.toBeNull());
        await act(async () => { await screen!.findByTestId('account-service-continuation-failure-action')!.props.onPress(); });
        expect(router.push).toHaveBeenLastCalledWith(expect.objectContaining({ params: expect.objectContaining({
            accountServiceIdentity: fixture.service.serverIdentityId,
            accountIntent: JSON.stringify({ kind: 'enroll', homeServerIdentityId: fixture.home.homeServerIdentityId }),
        }) }));
    });

    it('keeps what the service offers in view when it cannot find Homes, with a way to change it and no sign-in', async () => {
        // A released service that predates Home discovery answers /v1/features without the
        // account-directory capability or a canonical URL. Offering "Sign in" there only leads to
        // a generic failure, so the section says what is true and how to move on.
        const legacyEndpoint = 'https://legacy-cloud.test';
        boundary.request.mockImplementation(async (requestEndpoint: string, path: string, init?: RequestInit) => {
            if (requestEndpoint === legacyEndpoint && path === '/v1/features') {
                return new Response(JSON.stringify(createRootLayoutFeaturesResponse({
                    capabilities: { serverIdentity: { serverIdentityId: 'srv_legacy' } },
                })), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            return fixture.request(requestEndpoint, path, init);
        });
        await setAccountServiceEndpoint({ url: legacyEndpoint, source: 'user' });

        screen = await renderScreen(<AccountServiceSettingsSection />);
        await vi.waitFor(() => expect(screen?.findByTestId('settings-account-service-notice')).not.toBeNull());

        expect(screen.findByTestId('settings-account-service-invitation')).not.toBeNull();
        // The intro already says what the service adds; a trouble state is that intro plus one notice.
        expect(screen.findByTestId('settings-account-service-benefits')).toBeNull();
        // The failure and its recovery action share a narrow phone row. Its title must
        // grow with the text rather than hide the reason the service cannot be used.
        const notice = screen.findAll((node) => node.props.testID === 'settings-account-service-notice'
            && typeof node.props.title === 'string')[0]!;
        const paintedTitle = screen.findAll((node) => node.props.children === notice.props.title
            && typeof node.props.numberOfLines === 'number');
        expect(paintedTitle.length).toBeGreaterThan(0);
        expect(paintedTitle.every((node) => node.props.numberOfLines <= 0)).toBe(true);
        expect(screen.findAllByProps({ testID: 'settings-account-service-methods' })).toHaveLength(0);
        expect(screen.findAllByType(ItemRowActions)).toHaveLength(0);
        // One way to change the service: the notice carries it, so the section header does not.
        expect(screen.findByTestId('settings-account-service-change-service')).toBeNull();
        expect(Modal.alertAsync).not.toHaveBeenCalled();

        await act(async () => {
            await screen!.findByTestId('settings-account-service-notice-change')!.props.onPress();
        });
        expect(screen.findByTestId('settings-account-service-chooser')).not.toBeNull();
        expect(screen.findByTestId('settings-account-service-selection')).toBeNull();
    });
});

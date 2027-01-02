import { projectAuthEntryMethodCapabilities } from '@/auth/capabilities/authMethodCapabilities';
import type { AuthEntryActionV1 } from '@happier-dev/protocol/auth/entry';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { ExternalOAuthParamsResponseSchema } from '@happier-dev/protocol/auth/externalOAuth';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import type { AccountServiceAuthenticationFlowProps } from './AccountServiceAuthenticationFlow';

const network = vi.hoisted(() => ({ request: vi.fn() }));
const linking = vi.hoisted(() => ({ openURL: vi.fn(async () => {}) }));
const host = vi.hoisted(() => ({ os: 'web', sameTab: vi.fn(), stored: new Map<string, string>() }));
const desktop = vi.hoisted(() => ({ invoke: vi.fn(), receive: null as ((urls: string[]) => void) | null }));

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    listenDesktopHostEvent: async (_event: string, receive: (urls: string[]) => void) => {
        desktop.receive = receive;
        return () => { desktop.receive = null; };
    },
}));

installTokenStorageWebPlatformMocks({ reactNative: async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Linking: linking, Platform: { get OS() { return host.os; } } });
}, secureStore: () => ({
    getItemAsync: async (key: string) => host.stored.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { host.stored.set(key, value); },
    deleteItemAsync: async (key: string) => { host.stored.delete(key); },
}) });
installTokenStorageTestIsolation('account-service-auth-flow');

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const { Modal } = await import('@/modal');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { completeAccountDirectoryCertificateReturn } = await import('@/auth/accountDirectory/accountDirectoryCertificateSignIn');
const { installDesktopDeepLinks } = await import('@/desktop/deepLinks/installDesktopDeepLinks');
const { AccountServiceAuthenticationFlow } = await import('./AccountServiceAuthenticationFlow');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');

const capability = {
    version: 1 as const,
    homeDirectory: true,
    homeEnrollment: true,
    homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) },
};

function directoryActions(actions: Extract<AuthEntryActionV1, { kind: 'authenticate' }>[]): AccountServiceAuthenticationFlowProps['service']['authenticationActions'] {
    const projected = projectAuthEntryMethodCapabilities({ v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null, actions });
    return projected.authenticationActions.map(({ method, action, execution }) => {
        if (execution.kind === 'email_password') throw new Error('Unexpected authentication method in the Directory fixture');
        return { method, action, execution };
    });
}

const service = {
    authority: {
        endpointUrl: 'https://accounts.example.test', serverIdentityId: 'srv_accounts',
        canonicalServerUrl: 'https://accounts.example.test', capability,
        snapshot: { status: 'ready' as const, features: createRootLayoutFeaturesResponse(), serverIdentityId: 'srv_accounts' },
    },
    displayName: 'Acme',
    authenticationActions: directoryActions([
        { kind: 'authenticate', methodId: 'github', action: 'provision', mode: 'either', origin: 'home', presentation: { displayName: 'GitHub' } },
        { kind: 'authenticate', methodId: 'github', action: 'login', mode: 'keyless', origin: 'home', presentation: { displayName: 'GitHub' } },
        { kind: 'authenticate', methodId: 'key_challenge', action: 'provision', mode: 'keyed', origin: 'home', presentation: { displayName: 'Secret key' } },
        { kind: 'authenticate', methodId: 'key_challenge', action: 'login', mode: 'keyed', origin: 'home', presentation: { displayName: 'Secret key' } },
    ]),
    transport: { runtimeOrigin: 'https://accounts-contact.example.test' },
} satisfies AccountServiceAuthenticationFlowProps['service'];
const intent = { kind: 'enter', target: { kind: 'automatic' } } as const;
const target = { endpoint: service.authority.endpointUrl, serverIdentityId: service.authority.serverIdentityId };
function startResponse() {
    return Response.json(ExternalOAuthParamsResponseSchema.parse({
        url: 'https://oauth.example.test/start', purpose: 'account_directory', credentialTarget: 'account_directory',
        endpointUrl: service.authority.endpointUrl, endpointServerIdentityId: service.authority.serverIdentityId,
        canonicalServerUrl: service.authority.canonicalServerUrl,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }));
}

describe('AccountServiceAuthenticationFlow', () => {
    let restoreStorage: () => void;
    let restoreLocks: () => void;
    beforeEach(() => {
        host.os = 'web';
        host.stored.clear();
        host.sameTab.mockClear();
        vi.stubGlobal('window', { location: { assign: linking.openURL } });
        restoreStorage = installLocalStorageMock().restore;
        restoreLocks = installWebLockManagerMock().restore;
        network.request.mockReset();
        setRuntimeFetch(network.request);
        network.request.mockImplementation(async () => startResponse());
        linking.openURL.mockClear();
    });
    afterEach(() => { vi.unstubAllGlobals(); restoreLocks(); restoreStorage(); });

    it('shows one entry per provider and starts the ordinary sign-in proof', async () => {
        const screen = await renderScreen(<AccountServiceAuthenticationFlow service={service} intent={intent} onPostAuthContinuation={() => {}}
            returnTo="/setup/wizard" onResult={vi.fn()} onExternalAuthStarted={vi.fn()} onBack={vi.fn()} />);
        expect(screen.findByTestId('account-service-auth-github-provision-either')).toBeNull();
        expect([
            screen.findByTestId('account-service-auth-github-login-keyless')?.props.testID,
            screen.findByTestId('account-service-auth-key_challenge-provision-keyed')?.props.testID,
            screen.findByTestId('account-service-auth-key_challenge-login-keyed')?.props.testID,
        ]).toEqual([
            'account-service-auth-github-login-keyless',
            'account-service-auth-key_challenge-provision-keyed',
            'account-service-auth-key_challenge-login-keyed',
        ]);
        await screen.pressByTestIdAsync('account-service-auth-github-login-keyless');
        expect(screen.findByTestId('oauth-browser-wait-title')).toBeNull();
        const [url] = network.request.mock.calls[0]!;
        expect(new URL(String(url)).origin).toBe(service.transport.runtimeOrigin);
        expect(new URL(String(url)).searchParams.get('mode')).toBe('keyless');
        expect(new URL(String(url)).searchParams.get('proofHash')).toMatch(/^[a-f0-9]{64}$/);
        expect(new URL(String(url)).pathname).toBe('/v1/auth/external/github/params');
        await waitForHomeGovernance(async () => {
            expect(linking.openURL, screen.getTextContent()).toHaveBeenCalledWith('https://oauth.example.test/start');
            expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toMatchObject({
                mode: 'keyless', entryIntent: intent, returnTo: '/setup/wizard',
            });
        });
    });

    it('starts generated-key provisioning without opening the key-entry form', async () => {
        const screen = await renderScreen(<AccountServiceAuthenticationFlow service={service} intent={intent} onPostAuthContinuation={() => {}}
            returnTo="/setup/wizard" onResult={vi.fn()} onExternalAuthStarted={vi.fn()} onBack={vi.fn()} />);

        await screen.pressByTestIdAsync('account-service-auth-key_challenge-provision-keyed');

        expect(screen.findByTestId('restore-manual-secret-input')).toBeNull();
        expect(screen.findByTestId('account-directory-key-provision-pending') ?? screen.findByTestId('account-directory-key-provision-failed')).not.toBeNull();
    });

    it.each([
        ['ios', 'github', { displayName: 'GitHub' }],
        ['android', 'acme-sso', { displayName: 'Acme SSO', iconHint: 'shield-check', providerKind: 'oidc' }],
    ] as const)('opens the %s browser wait for %s and goes Back to the methods', async (os, providerId, presentation) => {
        host.os = os;
        vi.stubGlobal('window', { location: { assign: host.sameTab } });
        const authenticationActions = directoryActions([
            { kind: 'authenticate', methodId: providerId, action: 'login', mode: 'keyless', origin: 'home', presentation },
        ]);
        const screen = await renderScreen(<AccountServiceAuthenticationFlow service={{ ...service, authenticationActions }} intent={intent}
            onPostAuthContinuation={() => {}} returnTo="/setup/wizard" onResult={vi.fn()}
            onExternalAuthStarted={vi.fn()} onBack={vi.fn()} />);

        const method = `account-service-auth-${providerId}-login-keyless`;
        await screen.pressByTestIdAsync(method);

        expect(linking.openURL).toHaveBeenCalledExactlyOnceWith('https://oauth.example.test/start');
        expect(host.sameTab).not.toHaveBeenCalled();
        expect(screen.findByTestId('oauth-browser-wait-title')).toBeTruthy();
        expect(screen.findByTestId(method)).toBeNull();
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toMatchObject({ provider: providerId, returnTo: '/setup/wizard', presentation });

        await screen.pressByTestIdAsync('oauth-browser-wait-back');
        expect(screen.findByTestId(method)).toBeTruthy();
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
    });

    it('routes the desktop GitHub return only to the initiating wait and cancels it on Back', async () => {
        desktop.invoke.mockReset().mockResolvedValue(null);
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: desktop.invoke });
        vi.stubGlobal('window', { location: { assign: host.sameTab } });
        const nextAttempt = vi.fn().mockReturnValueOnce('desktop-attempt-one').mockReturnValueOnce('desktop-attempt-two');
        network.request.mockImplementation(async () => Response.json({
            ...await startResponse().json(), desktopAttemptId: nextAttempt(),
        }));
        const navigate = vi.fn();
        const stop = installDesktopDeepLinks(navigate);
        try {
            const screen = await renderScreen(<AccountServiceAuthenticationFlow service={service} intent={intent}
                onPostAuthContinuation={() => {}} returnTo="/setup/wizard" onResult={vi.fn()}
                onExternalAuthStarted={vi.fn()} onBack={vi.fn()} />);

            await screen.pressByTestIdAsync('account-service-auth-github-login-keyless');
            expect(desktop.invoke).toHaveBeenCalledWith('plugin:opener|open_url', { url: 'https://oauth.example.test/start' });
            expect(host.sameTab).not.toHaveBeenCalled();
            expect(screen.findByTestId('oauth-browser-wait-title')).toBeTruthy();
            expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toMatchObject({ desktopAttemptId: 'desktop-attempt-one' });

            await screen.pressByTestIdAsync('oauth-browser-wait-back');
            expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
            await screen.pressByTestIdAsync('account-service-auth-github-login-keyless');

            const returnQuery = new URLSearchParams({
                flow: 'auth', purpose: 'account_directory', endpointUrl: target.endpoint,
                endpointServerIdentityId: target.serverIdentityId, pending: 'oauth-child-pending',
            });
            const returnLink = (id: string) => `happier://oauth/github?${returnQuery}&desktopAttemptId=${id}`;
            await act(async () => {
                desktop.receive?.([returnLink('desktop-attempt-one')]);
                await new Promise(resolve => setTimeout(resolve, 0));
            });
            expect(navigate).not.toHaveBeenCalled();
            expect(screen.findByTestId('oauth-browser-wait-title')).toBeTruthy();
            desktop.receive?.([returnLink('desktop-attempt-two')]);
            await vi.waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith(
                `/oauth/github?${returnQuery}&desktopAttemptId=desktop-attempt-two`,
            ));
        } finally {
            stop();
        }
    });

    it('routes the current desktop Account Service certificate return after Back and retry', async () => {
        desktop.invoke.mockReset().mockResolvedValue(null);
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: desktop.invoke });
        vi.stubGlobal('window', { location: { assign: host.sameTab } });
        const authenticationActions = directoryActions([
            { kind: 'authenticate', methodId: 'mtls', action: 'login', mode: 'keyless', origin: 'home', presentation: { displayName: 'Certificate' } },
        ]);
        const navigate = vi.fn<(href: string) => void>();
        const stop = installDesktopDeepLinks(navigate);
        try {
            const screen = await renderScreen(<AccountServiceAuthenticationFlow service={{ ...service, authenticationActions }} intent={intent}
                onPostAuthContinuation={() => {}} returnTo="/setup/wizard" onResult={vi.fn()}
                onExternalAuthStarted={vi.fn()} onBack={vi.fn()} />);

            const method = 'account-service-auth-mtls-login-keyless';
            const startBrowserSignIn = async () => {
                await screen.pressByTestIdAsync(method);
                expect(screen.findByTestId('oauth-browser-wait-title')).toBeTruthy();
                const opened = desktop.invoke.mock.calls.filter(([command]) => command === 'plugin:opener|open_url').at(-1);
                const start = new URL(String(opened?.[1]?.url));
                const callback = new URL(start.searchParams.get('returnTo') ?? '');
                callback.searchParams.set('error', 'mtls-required');
                return callback.href;
            };

            const cancelled = await startBrowserSignIn();
            await screen.pressByTestIdAsync('oauth-browser-wait-back');
            expect(screen.findByTestId(method)).toBeTruthy();
            const current = await startBrowserSignIn();

            await act(async () => {
                desktop.receive?.([cancelled, 'happier://terminal?key=next']);
                await new Promise(resolve => setTimeout(resolve, 0));
            });
            expect(navigate).toHaveBeenCalledExactlyOnceWith('/terminal/connect#key=next');
            navigate.mockClear();

            desktop.receive?.([current]);
            await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
            const returnRoute = new URL(navigate.mock.lastCall![0], 'https://app.example.test');
            expect(returnRoute.pathname).toBe('/mtls');
            await expect(completeAccountDirectoryCertificateReturn(Object.fromEntries(returnRoute.searchParams)))
                .rejects.toMatchObject({ code: 'mtls-required' });
            expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
        } finally {
            stop();
        }
    });

    it('claims a browser certificate return at the saved Account Service address', async () => {
        desktop.invoke.mockReset().mockResolvedValue(null);
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: desktop.invoke });
        const gateway = service.authority.endpointUrl;
        const address = service.transport.runtimeOrigin;
        const identity = service.authority.serverIdentityId;
        const { seedPersistedHomeProfilesForTests } = await import('@/dev/testkit/fixtures/persistedHomeProfiles');
        await seedPersistedHomeProfilesForTests({
            activeServerId: identity,
            profiles: [{
                id: identity, name: 'Acme', serverIdentityId: identity, serverUrl: gateway, canonicalServerUrl: gateway,
                addressSelection: { enteredUrl: address, canonicalServerUrl: gateway, serverIdentityId: identity,
                    selectedBy: 'person', useCanonical: false },
                createdAt: 1, updatedAt: 1, lastUsedAt: 1,
            }],
        });
        const claims: string[] = [];
        network.request.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin === gateway) return new Response('No required SSL certificate was sent', { status: 400 });
            if (url.origin !== address) throw new Error('Unexpected Account Service address');
            if (url.pathname === '/v1/auth/mtls/claim' && init?.method === 'POST') {
                claims.push(url.href);
                return Response.json({ success: true, token: 'service-session' });
            }
            return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
                serverIdentity: { serverIdentityId: identity }, server: { canonicalServerUrl: gateway },
                accountDirectory: capability,
            } }));
        });
        const authenticationActions = directoryActions([
            { kind: 'authenticate', methodId: 'mtls', action: 'login', mode: 'keyless', origin: 'home', presentation: { displayName: 'Certificate' } },
        ]);
        const navigate = vi.fn<(href: string) => void>();
        const stop = installDesktopDeepLinks(navigate);
        try {
            const screen = await renderScreen(<AccountServiceAuthenticationFlow service={{ ...service, authenticationActions }} intent={intent}
                onPostAuthContinuation={() => {}} returnTo="/setup/wizard" onResult={vi.fn()}
                onExternalAuthStarted={vi.fn()} onBack={vi.fn()} />);
            await screen.pressByTestIdAsync('account-service-auth-mtls-login-keyless');
            expect(screen.findByTestId('oauth-browser-wait-title')).toBeTruthy();
            const opened = desktop.invoke.mock.calls.find(([command]) => command === 'plugin:opener|open_url');
            const start = new URL(String(opened?.[1]?.url));
            expect(start.origin + start.pathname).toBe(gateway + '/v1/auth/mtls/start');
            const callback = new URL(start.searchParams.get('returnTo') ?? '');
            expect(callback.searchParams.get('accountServiceEndpoint')).toBe(gateway);
            expect(callback.searchParams.get('accountServiceIdentity')).toBe(identity);
            callback.searchParams.set('code', 'one-time-code');
            desktop.receive?.([callback.href]);
            await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
            const route = new URL(navigate.mock.lastCall![0], 'https://app.example.test');
            expect(route.pathname).toBe('/mtls');
            const params = Object.fromEntries(route.searchParams);
            await expect(completeAccountDirectoryCertificateReturn({ ...params, state: 'another-attempt' }))
                .rejects.toMatchObject({ code: 'invalid-code' });
            expect(network.request).not.toHaveBeenCalled();

            await expect(completeAccountDirectoryCertificateReturn(params)).resolves.toMatchObject({ kind: 'authenticated' });
            expect(claims).toEqual([address + '/v1/auth/mtls/claim']);
            expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).not.toBeNull();
        } finally {
            stop();
        }
    });

    describe('with a certificate the service has no Account for', () => {
        const certificate = (action: 'login' | 'provision', mode: 'keyed' | 'keyless') => ({
            kind: 'authenticate', methodId: 'mtls', action, mode, origin: 'home', presentation: { displayName: 'Certificate' },
        } as const);
        const signIn = 'account-service-auth-mtls-login-keyless';
        let claims: Record<string, unknown>[];
        async function renderAtService(actions: Parameters<typeof directoryActions>[0]) {
            vi.stubGlobal('location', new URL(service.authority.endpointUrl));
            claims = [];
            network.request.mockImplementation(async (input, init) => {
                const url = new URL(String(input));
                if (url.pathname === '/v1/auth/mtls') {
                    const body: Record<string, unknown> = JSON.parse(String(init?.body));
                    claims.push(body);
                    return body.provisionPlain === true
                        ? Response.json({ success: true, token: 'service-session' })
                        : Response.json({ error: 'keyed-authentication-required' }, { status: 403 });
                }
                return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
                    serverIdentity: { serverIdentityId: service.authority.serverIdentityId },
                    server: { canonicalServerUrl: service.authority.canonicalServerUrl }, accountDirectory: capability,
                } }));
            });
            return await renderScreen(<AccountServiceAuthenticationFlow
                service={{ ...service, transport: undefined, authenticationActions: directoryActions(actions) }} intent={intent}
                onPostAuthContinuation={() => {}} returnTo="/setup/wizard" onResult={vi.fn()}
                onExternalAuthStarted={vi.fn()} onBack={vi.fn()} />);
        }
        afterEach(() => { vi.restoreAllMocks(); });

        it('says so and leads back when the service creates none with a certificate', async () => {
            const alert = vi.spyOn(Modal, 'alertAsync');
            const confirm = vi.spyOn(Modal, 'confirm');
            const screen = await renderAtService([certificate('login', 'keyless')]);
            await screen.pressByTestIdAsync(signIn);
            await vi.waitFor(() => expect(screen.findByTestId('account-service-auth-launch-failed')).not.toBeNull());
            expect(screen.getTextContent()).toContain('welcome.certificateNoAccountTitle');
            expect(screen.getTextContent()).toContain('welcome.certificateNoAccountBody');
            expect(screen.getTextContent()).toContain('common.back');
            expect(screen.getTextContent()).not.toContain('common.retry');
            expect(alert).not.toHaveBeenCalled();
            expect(confirm).not.toHaveBeenCalled();
            expect(claims).toHaveLength(1);
        });

        it.each(['plain', 'cancel'] as const)('shows one certificate button and creates an Account only after the encryption choice (%s)', async (answer) => {
            const alert = vi.spyOn(Modal, 'alertAsync').mockImplementation(async (_title, _message, buttons) => {
                expect(claims).toEqual([{ credentialKind: 'account_directory' }]);
                buttons?.find(({ text }) => text === (answer === 'plain' ? 'welcome.chooseEncryptionPlain' : 'common.cancel'))?.onPress?.();
            });
            const screen = await renderAtService([
                certificate('login', 'keyless'), certificate('provision', 'keyed'), certificate('provision', 'keyless'),
            ]);
            expect(screen.findByTestId(signIn)?.props.accessibilityLabel).toBe('welcome.signInWithCertificate');
            expect(screen.findByTestId('account-service-auth-mtls-provision-keyed')).toBeNull();
            expect(screen.findByTestId('account-service-auth-mtls-provision-keyless')).toBeNull();
            await screen.pressByTestIdAsync(signIn);
            await vi.waitFor(() => expect(alert).toHaveBeenCalledOnce());
            expect(alert.mock.calls[0]?.[0]).toBe('welcome.certificateNoAccountTitle');
            expect(alert.mock.calls[0]?.[2]?.map(({ text }) => text)).toEqual([
                'welcome.chooseEncryptionEncrypted', 'welcome.chooseEncryptionPlain', 'common.cancel',
            ]);
            if (answer === 'plain') {
                await vi.waitFor(async () => expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).not.toBeNull());
                expect(claims[1]).toMatchObject({ provisionPlain: true });
            } else {
                await vi.waitFor(() => expect(screen.findByTestId(signIn)?.props.accessibilityState?.disabled).not.toBe(true));
                expect(claims).toHaveLength(1);
                expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toBeNull();
            }
            expect(screen.findByTestId('account-service-auth-launch-failed')).toBeNull();
        });

        it('never names a button that creates an Account as a sign-in', async () => {
            const screen = await renderAtService([certificate('provision', 'keyless')]);
            expect(screen.findByTestId('account-service-auth-mtls-provision-keyless')?.props.accessibilityLabel)
                .toBe('welcome.continueWithCertificate');
        });
    });

    it('names an unreachable service when the sign-in cannot start', async () => {
        network.request.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        const screen = await renderScreen(<AccountServiceAuthenticationFlow service={service} intent={intent}
            onPostAuthContinuation={() => {}} returnTo="/setup/wizard" onResult={vi.fn()}
            onExternalAuthStarted={vi.fn()} onBack={vi.fn()} />);

        await screen.pressByTestIdAsync('account-service-auth-github-login-keyless');

        const card = screen.findByType(SurfaceStateCard).props;
        expect(card.title).toBe('settingsAccount.accountServiceOAuth.errors.unavailable.title');
        await screen.pressByTestIdAsync('account-service-auth-launch-failed-action');
        expect(screen.findByTestId('account-service-auth-github-login-keyless')).not.toBeNull();
    });

    it('says the sign-in did not finish when the service starts OAuth but the browser handoff rejects', async () => {
        vi.stubGlobal('window', { location: null });
        linking.openURL.mockRejectedValueOnce(new Error('OS rejected URL handoff'));
        const onExternalAuthStarted = vi.fn();
        const screen = await renderScreen(<AccountServiceAuthenticationFlow service={service} intent={intent}
            onPostAuthContinuation={() => {}} returnTo="/setup/wizard" onResult={vi.fn()}
            onExternalAuthStarted={onExternalAuthStarted} onBack={vi.fn()} />);

        await screen.pressByTestIdAsync('account-service-auth-github-login-keyless');

        expect(linking.openURL).toHaveBeenCalledWith('https://oauth.example.test/start');
        expect(onExternalAuthStarted).not.toHaveBeenCalled();
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
        expect(screen.findByType(SurfaceStateCard).props.title).toBe('settingsAccount.accountServiceOAuth.errors.notFinished.title');
        expect(screen.getTextContent()).toContain('settingsAccount.accountServiceOAuth.errors.notFinished.body');
        expect(screen.getTextContent()).not.toContain('welcome.serverUnavailableTitle');
        expect(screen.getTextContent()).not.toContain('welcome.signInServiceUnavailableTitle');
    });

    it('admits one sibling ceremony and releases the guard after a failed launch', async () => {
        const response = createDeferred<Response>();
        network.request.mockReturnValue(response.promise);
        const authenticationActions = [...service.authenticationActions, ...directoryActions([
            { kind: 'authenticate', methodId: 'google', action: 'login', mode: 'keyless', origin: 'home', presentation: { displayName: 'Google' } },
        ])];
        const screen = await renderScreen(<AccountServiceAuthenticationFlow service={{ ...service, authenticationActions }} intent={intent}
            onPostAuthContinuation={() => {}} returnTo="/setup/wizard" onResult={vi.fn()} onExternalAuthStarted={vi.fn()} onBack={vi.fn()} />);
        const first = screen.findByTestId('account-service-auth-github-login-keyless');
        const sibling = screen.findByTestId('account-service-auth-google-login-keyless');
        if (!first || !sibling) throw new Error('Expected both Account Service actions');
        const pressFirst = first.props.onPress;
        const pressSibling = sibling.props.onPress;
        act(() => { pressFirst(); pressSibling(); });
        await vi.waitFor(() => expect(network.request).toHaveBeenCalledTimes(1));
        await act(async () => response.resolve(Response.json({ error: 'authentication_failed' }, { status: 400 })));
        network.request.mockImplementation(async () => startResponse());
        await screen.pressByTestIdAsync('account-service-auth-launch-failed-action');
        await screen.pressByTestIdAsync('account-service-auth-github-login-keyless');
        expect(network.request).toHaveBeenCalledTimes(2);
    });

    it('does not open a returned OAuth URL after the invoking surface becomes stale', async () => {
        const response = createDeferred<Response>();
        let current = true;
        network.request.mockReturnValue(response.promise);
        const screen = await renderScreen(<AccountServiceAuthenticationFlow service={service} intent={intent} onPostAuthContinuation={() => {}}
            returnTo="/setup/wizard" onResult={vi.fn()} onExternalAuthStarted={vi.fn()} onBack={vi.fn()}
            isCurrent={() => current} />);

        const launch = screen.pressByTestIdAsync('account-service-auth-github-login-keyless');
        await vi.waitFor(() => expect(network.request).toHaveBeenCalledTimes(1));
        current = false;
        response.resolve(startResponse());
        await launch;

        expect(linking.openURL).not.toHaveBeenCalled();
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
    });

    it('forwards cancellation and does not open a late OAuth URL after the journey aborts', async () => {
        const response = createDeferred<Response>();
        network.request.mockReturnValue(response.promise);
        const controller = new AbortController();
        const screen = await renderScreen(<AccountServiceAuthenticationFlow service={service} intent={intent} onPostAuthContinuation={() => {}}
            returnTo="/setup/wizard" onResult={vi.fn()} onExternalAuthStarted={vi.fn()} onBack={vi.fn()}
            signal={controller.signal} />);

        const launch = screen.pressByTestIdAsync('account-service-auth-github-login-keyless');
        await vi.waitFor(() => expect(network.request).toHaveBeenCalledTimes(1));
        const signal = network.request.mock.calls[0]?.[1]?.signal as AbortSignal;
        expect(signal.aborted).toBe(false);
        controller.abort();
        expect(signal.aborted).toBe(true);
        response.resolve(startResponse());
        await launch;

        expect(linking.openURL).not.toHaveBeenCalled();
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
        expect(screen.findAllByTestId('account-service-auth-launch-failed')).toHaveLength(0);
    });
});

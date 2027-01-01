import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { resolveAppUrlScheme } from '@/utils/url/appScheme';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { teamSignInReturnPath } from '@/components/teams/entry/teamSignInPath';
import { getTempData, storeTempData } from '@/utils/sessions/tempDataStore';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import type { RuntimeFetch } from '@/utils/system/runtimeFetch';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import { executeHomeAuthentication, proveCurrentAccountTeamSignIn } from './executeHomeAuthentication';

// Network, the OS URL opener and the person-facing alert are the boundaries; TokenStorage,
// the github provider, the first-key guard and key generation stay real.
const boundary = vi.hoisted(() => ({
    request: vi.fn<RuntimeFetch>(),
    openUrl: vi.fn<(url: string) => Promise<void>>(),
    alert: vi.fn(),
    certificateOrigin: { current: '' },
}));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return await createReactNativeNativeMock({ platformOS: 'ios' }, {
        Linking: { openURL: boundary.openUrl },
    });
});
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async prepareBinding(origin: string) {
            return origin === boundary.certificateOrigin.current
                ? { status: 'ready', bindingId: 'approved' }
                : { status: 'unbound' };
        },
        async startEndpoint() {
            return { handle: 'approved', port: 49_151, capability: 'local-certificate-admission' };
        },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));

vi.mock('@/utils/system/runtimeFetch', () => {
    // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
    const mocked = { runtimeFetch: boundary.request ,
    get runtimeFetchManualResponse() { return this.runtimeFetch; },
};
    return mocked;
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal'))
    .createModalModuleMock({ spies: { alert: boundary.alert } }).module);

/**
 * Each test gets its own Home: TokenStorage keeps a process-local credential read cache
 * across tests in one module instance, and a distinct Home identity keeps them independent.
 */
function teamHome(name: string) {
    const target = {
        kind: 'descriptor' as const,
        authority: 'trusted_enrollment' as const,
        descriptor: {
            v: 1 as const,
            homeServerIdentityId: `srv_home-${name}`,
            canonicalServerUrl: `https://${name}.example.test`,
            revision: 1,
            endpoints: [{ kind: 'https' as const, url: `https://edge-${name}.example.test` }],
        },
    };
    const request = {
        method: { id: 'github', enabledActions: [{ id: 'provision', mode: 'keyed' }] },
        action: { id: 'provision', mode: 'keyed' },
        execution: { kind: 'oauth' as const, providerId: 'github', mode: 'keyed' as const },
        authority: { purpose: 'home' as const, target },
        intendedHome: target,
    } satisfies WelcomeAuthenticationMethod;
    return {
        request,
        returnTo: `/teams/team-1/sign-in?target=home-${name}`,
        endpoint: `https://edge-${name}.example.test`,
        credentialTarget: { serverUrl: `https://${name}.example.test`, serverId: `srv_home-${name}` },
    };
}

function requests(): Array<Readonly<{ url: URL; init: RequestInit | undefined }>> {
    return boundary.request.mock.calls.map(([input, init]) => ({ url: new URL(String(input)), init }));
}

describe('executeHomeAuthentication Team admission for a signed-in Account', () => {
    beforeEach(() => {
        boundary.request.mockReset();
        boundary.certificateOrigin.current = '';
        boundary.openUrl.mockReset();
        boundary.alert.mockReset();
        boundary.openUrl.mockResolvedValue(undefined);
        boundary.request.mockImplementation(async (input) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/features') return Response.json(
                createRootLayoutFeaturesResponse({ capabilities: { server: { webappUrl: 'https://private-app.example.test' } } }),
            );
            if (url.pathname === '/v1/connect/external/github/params') return Response.json({
                url: 'https://github.example.test/authorize?state=connect',
                purpose: 'team_admission', teamId: 'team-1', admissionReference: 'connect-attempt-1',
            });
            if (url.pathname === '/v1/auth/external/github/params') return Response.json({
                url: 'https://github.example.test/authorize?state=provision',
                purpose: 'team_admission', teamId: 'team-1', admissionReference: 'provision-attempt-1',
            });
            return new Response('{}', { status: 404 });
        });
    });

    it.each(['entry', 'settings'] as const)('uses the existing Account and Home certificate from Team %s', async (entry) => {
        const { request, returnTo, endpoint, credentialTarget } = teamHome(`signed-in-${entry}`);
        boundary.certificateOrigin.current = endpoint;
        expect(await TokenStorage.setCredentialsForServerUrl(
            credentialTarget.serverUrl, { serverId: credentialTarget.serverId }, { token: 'existing-account-token' },
        )).toBe(true);
        const onExternalAuthStarted = vi.fn();
        let pendingTarget = credentialTarget;

        if (entry === 'settings') {
            const profile = await adoptHomeProfile({
                descriptor: {
                    serverUrl: credentialTarget.serverUrl,
                    canonicalServerUrl: credentialTarget.serverUrl,
                    homeServerIdentityId: credentialTarget.serverId,
                },
                source: 'manual',
                addressSelection: {
                    serverIdentityId: credentialTarget.serverId,
                    enteredUrl: endpoint,
                    canonicalServerUrl: credentialTarget.serverUrl,
                    useCanonical: false,
                },
            });
            pendingTarget = { ...credentialTarget, serverId: profile.id };
            await expect(proveCurrentAccountTeamSignIn({
                target: { kind: 'saved_profile', profileRef: profile.id },
                teamId: 'team-1',
                providerId: 'github',
                presentation: undefined,
                returnTo,
            })).resolves.toBeUndefined();
        } else {
            await executeHomeAuthentication({
                request,
                loginWithCredentials: vi.fn(),
                returnTo,
                teamAdmission: { teamId: 'team-1', origin: 'team' },
                onAuthenticated: vi.fn(),
                onExternalAuthStarted,
            });
            expect(onExternalAuthStarted).toHaveBeenCalledTimes(1);
        }

        expect(boundary.alert).not.toHaveBeenCalled();
        // One authenticated connect start at the exact Home, proven by the saved bearer;
        // the provisioning start (whose fresh seed would become a new Account) never runs.
        expect(requests().map(({ url }) => `${url.origin}${url.pathname}`)).toEqual([
            'http://127.0.0.1:49151/v1/features',
            'http://127.0.0.1:49151/v1/connect/external/github/params',
        ]);
        const [, connect] = requests();
        expect(Object.fromEntries(connect!.url.searchParams)).toEqual({
            purpose: 'team_admission', teamId: 'team-1', origin: 'team', desktopCallbackScheme: resolveAppUrlScheme(),
        });
        const headers = new Headers(connect!.init?.headers);
        expect(headers.get('Authorization')).toBe('Bearer existing-account-token');
        expect(headers.get('x-happier-home-client-certificate-admission')).toBe('local-certificate-admission');
        // The continuation is bound to the exact Home whose credential started it,
        // never to whichever Home happens to be focused when the browser returns.
        expect(await TokenStorage.getPendingExternalConnect()).toEqual({ provider: 'github', returnTo, ...pendingTarget });
        expect((await TokenStorage.readPendingExternalAuthState()).value).toBeNull();
        expect(boundary.openUrl).toHaveBeenCalledWith('https://github.example.test/authorize?state=connect');
    });

    it('keeps the provisioning start for a device with no credential on that Home', async () => {
        const { request, endpoint, credentialTarget } = teamHome('new-device');
        const scope = { serverId: credentialTarget.serverId, accountId: 'draft-account' };
        const draftIntent = { kind: 'newSessionTeamSignIn', draftId: 'draft-1', draftScope: scope, scope, teamId: 'team-1' };
        const intentId = storeTempData(draftIntent);
        const draftReturnTo = '/new?' + new URLSearchParams({
            draftId: 'draft-1', draftServerId: scope.serverId, draftAccountId: scope.accountId,
            spawnServerId: scope.serverId, teamSignInIntentId: intentId,
        });
        const returnTo = teamSignInReturnPath({ teamId: 'team-1', carrier: 'home-new-device', returnTo: draftReturnTo });
        await executeHomeAuthentication({
            request,
            loginWithCredentials: vi.fn(),
            returnTo,
            teamAdmission: { teamId: 'team-1', origin: 'team' },
            onAuthenticated: vi.fn(),
        });

        expect(boundary.alert).not.toHaveBeenCalled();
        expect(requests().map(({ url }) => `${url.origin}${url.pathname}`)).toEqual([
            `${endpoint}/v1/features`,
            `${endpoint}/v1/auth/external/github/params`,
        ]);
        const [, start] = requests();
        // The keyed start carries a freshly minted public key for the new Account.
        expect(start!.url.searchParams.get('publicKey')).toEqual(expect.any(String));
        expect(start!.url.searchParams.get('proofHash')).toMatch(/^[a-f0-9]{64}$/);
        expect(start!.url.searchParams.get('teamId')).toBe('team-1');
        expect(await TokenStorage.getPendingExternalConnect()).toBeNull();
        const pending = (await TokenStorage.readPendingExternalAuthStateForServerUrl(
            endpoint, { serverId: credentialTarget.serverId },
        )).value;
        expect(pending).toMatchObject({
            provider: 'github',
            secret: expect.any(String),
            teamContinuation: {
                purpose: 'team_admission', admissionReference: 'provision-attempt-1', teamId: 'team-1', homeServerIdentityId: credentialTarget.serverId,
                returnTo: draftReturnTo,
                draftIntent,
            },
        });
        expect(getTempData(intentId)).toEqual(draftIntent);
        expect(boundary.openUrl).toHaveBeenCalledWith('https://github.example.test/authorize?state=provision');
    });
});

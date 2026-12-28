import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { ModalProvider } from '@/modal';
import type { ExecuteHomeAuthenticationOptions } from './executeHomeAuthentication';
import { encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';
import { digest } from '@/platform/digest';

import { acquireAccountServiceAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { initializeMobileOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import type { RuntimeFetch } from '@/utils/system/runtimeFetch';
import type { HomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { executeHomeAuthentication } from './executeHomeAuthentication';
import { scheduleCreatedAccountPqEnrollment } from './scheduleCreatedAccountPqEnrollment';

const boundary = vi.hoisted(() => {
    const environment: { scheme: string | undefined } = { scheme: undefined };
    return {
        request: vi.fn<RuntimeFetch>(),
        openUrl: vi.fn<(url: string) => Promise<void>>(),
        approvedCertificateOrigin: { current: '' },
        trial: {
            enabled: false, chosen: '', saved: 'original', cancelled: [] as string[],
            beforeSave: undefined as (() => Promise<void>) | undefined,
        },
        managed: { raw: null as string | null, changed: undefined as (() => void) | undefined },
        certificatePreparationFailure: { current: null as HomeClientCertificateFailureCode | null },
        startEndpoint: vi.fn(async (_origin: string, bindingId: string) => ({
            handle: bindingId, port: 49_151, capability: bindingId === 'approved' ? 'local-certificate-admission' : bindingId,
        })),
        environment,
    };
});

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return await createReactNativeNativeMock({ platformOS: 'ios' }, {
        Linking: { openURL: boundary.openUrl },
    });
});
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async choose(_origin: string, attempt: string) {
            boundary.trial.chosen = attempt;
            return { status: 'selected', binding: {
                status: 'available', locked: false, managed: false, label: 'New', issuer: null, expiresAt: null,
            } };
        },
        async cancel(_origin: string, attempt: string) { boundary.trial.cancelled.push(attempt); },
        async commitTrial(_origin: string, attempt: string) {
            await boundary.trial.beforeSave?.();
            boundary.trial.saved = attempt;
            return { status: 'committed', previousBindingId: 'approved', binding: {
                status: 'available', locked: false, managed: false, label: 'New', issuer: null, expiresAt: null,
            } };
        },
        async readBinding(origin: string) {
            if (origin !== boundary.approvedCertificateOrigin.current) return null;
            return { status: 'available', locked: false, managed: !boundary.trial.enabled, label: 'Original', issuer: null, expiresAt: null };
        },
        async prepareBinding(origin: string, attempt?: string) {
            if (attempt) return { status: 'ready', bindingId: 'staged' };
            if (boundary.certificatePreparationFailure.current) {
                return { status: 'failed', code: boundary.certificatePreparationFailure.current };
            }
            return origin === boundary.approvedCertificateOrigin.current
                ? { status: 'ready', bindingId: 'approved' }
                : { status: 'unbound' };
        },
        async readManagedOrganizationPolicy() { return boundary.managed.raw; },
        async readManagedBinding(_origin: string, reference: string, locked: boolean, raw: string) {
            if (raw !== boundary.managed.raw || reference !== 'home-grant') return null;
            return { status: 'available', locked, managed: true, label: 'Organisation', issuer: null, expiresAt: null };
        },
        async prepareManagedBinding(_origin: string, reference: string, _locked: boolean, raw: string, scope: string) {
            if (raw === boundary.managed.raw && reference === (scope === 'home' ? 'home-grant' : 'service-grant')) {
                return { status: 'ready', bindingId: reference };
            }
            return { status: 'failed', code: 'client_certificate_unavailable' };
        },
        addListener(event: string, listener: () => void) {
            if (event === 'managedOrganizationPolicyChanged') boundary.managed.changed = listener;
            return { remove() {} };
        },
        startEndpoint: boundary.startEndpoint,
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
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('expo-constants', async (importOriginal) => {
    const actual = await importOriginal<typeof import('expo-constants')>();
    return {
        ...actual,
        default: {
            ...actual.default,
            expoConfig: {
                ...actual.default.expoConfig,
                get scheme() { return boundary.environment.scheme; },
            },
        },
    };
});

const target = {
    kind: 'descriptor' as const,
    authority: 'trusted_enrollment' as const,
    descriptor: {
        v: 1 as const,
        homeServerIdentityId: 'srv_home_team',
        canonicalServerUrl: 'https://home.example.test',
        revision: 1,
        endpoints: [{ kind: 'https' as const, url: 'https://edge.example.test' }],
    },
};
const request = {
    method: { id: 'mtls', enabledActions: [{ id: 'login', mode: 'keyless' }] },
    action: { id: 'login', mode: 'keyless' },
    execution: { kind: 'mtls' },
    authority: { purpose: 'home', target },
    intendedHome: target,
} satisfies WelcomeAuthenticationMethod;
const credentialTarget = { serverId: 'srv_home_team', serverUrl: 'https://edge.example.test' };

async function setManagedGrants(home?: string) {
    boundary.managed.raw = home ? JSON.stringify({
        schemaVersion: 4,
        organization: 'Example',
        home: { url: home, locked: true, clientCertificate: { reference: 'home-grant', locked: true } },
        accountService: { url: `${new URL(home).origin}/account`, locked: true, clientCertificate: { reference: 'service-grant', locked: true } },
    }) : null;
    boundary.managed.changed?.();
    await initializeMobileOrganizationPolicy();
}

const admissionHeader = 'x-happier-home-client-certificate-admission';

describe('executeHomeAuthentication native mTLS', () => {
    beforeEach(async () => {
        await setManagedGrants();
        boundary.request.mockReset();
        boundary.openUrl.mockReset();
        boundary.environment.scheme = undefined;
        boundary.approvedCertificateOrigin.current = '';
        boundary.certificatePreparationFailure.current = null;
        boundary.startEndpoint.mockClear();
        boundary.trial.enabled = false;
        boundary.trial.chosen = '';
        boundary.trial.saved = 'original';
        boundary.trial.cancelled.length = 0;
        boundary.trial.beforeSave = undefined;
        boundary.request.mockResolvedValue(new Response(JSON.stringify({
            startUrl: '/v1/auth/mtls/start/browser?reference=opaque',
            admissionReference: 'mtls-admission-1',
        }), { status: 200 }));
        boundary.openUrl.mockResolvedValue(undefined);
    });

    it('explains why certificate sign-in cannot use an Iroh-only Home', async () => {
        const irohTarget = {
            ...target,
            descriptor: {
                ...target.descriptor,
                endpoints: [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] }],
            },
        };
        await expect(executeHomeAuthentication({
            request: { ...request, authority: { purpose: 'home', target: irohTarget }, intendedHome: irohTarget },
            returnTo: '/',
            loginWithCredentials: vi.fn(),
        })).resolves.toEqual({ kind: 'certificate_failed', reason: 'no_https_address' });
        expect(boundary.request).not.toHaveBeenCalled();
        expect(boundary.openUrl).not.toHaveBeenCalled();
    });

    it('requires explicit consent before automatic native certificate entry opens a chooser or browser', async () => {
        const options = { request, returnTo: '/', loginWithCredentials: vi.fn(), automatic: true } as const;
        await expect(executeHomeAuthentication(options)).resolves.toEqual({ kind: 'certificate_failed', reason: 'consent_required' });
        expect(boundary.request).not.toHaveBeenCalled();
        expect(boundary.openUrl).not.toHaveBeenCalled();
        expect(options.loginWithCredentials).not.toHaveBeenCalled();
    });

    it('hands a cross-origin browser to the exact certificate gateway and returns to the initiating web app', async () => {
        const originalOs = Platform.OS;
        Platform.OS = 'web';
        const location = { origin: 'https://app.example.test', assign: vi.fn() };
        vi.stubGlobal('location', location);
        vi.stubGlobal('window', { location });
        const storage = installLocalStorageMock();
        const locks = installWebLockManagerMock();
        const loginWithCredentials = vi.fn();
        const gateway = 'https://edge.example.test:8443/happier';
        const descriptor = { ...target.descriptor, endpoints: [{ kind: 'https' as const, url: gateway }] };
        const crossOriginTarget = { ...target, descriptor };
        try {
            await expect(executeHomeAuthentication({
                request: { ...request, authority: { purpose: 'home', target: crossOriginTarget }, intendedHome: crossOriginTarget },
                loginWithCredentials,
                returnTo: '/setup/wizard',
            })).resolves.toEqual({ kind: 'handled' });

            expect(location.assign).toHaveBeenCalledOnce();
            const start = new URL(String(location.assign.mock.calls[0]?.[0]));
            expect(start.origin + start.pathname).toBe(gateway + '/v1/auth/mtls/start');
            expect(start.searchParams.get('returnTo')).toBe('https://app.example.test/mtls');
            const pending = await TokenStorage.readPendingExternalAuthStateForServerUrl(
                gateway, { serverId: descriptor.homeServerIdentityId },
            );
            expect(pending.value).toMatchObject({
                provider: 'mtls', returnTo: '/setup/wizard', proof: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
            });
            expect(start.searchParams.get('proofHash'))
                .toBe(encodeHex(await digest('SHA-256', new TextEncoder().encode(pending.value!.proof!))).toLowerCase());
            expect(start.href).not.toContain(pending.value!.proof!);
            expect(boundary.request).not.toHaveBeenCalled();
            expect(loginWithCredentials).not.toHaveBeenCalled();
        } finally {
            locks.restore();
            storage.restore();
            vi.unstubAllGlobals();
            Platform.OS = originalOs;
        }
    });

    it.each(['', '/'])('stores a browser sign-in under the Home’s own address with canonical suffix %j', async suffix => {
        const originalOs = Platform.OS;
        Platform.OS = 'web';
        const location = { origin: 'https://app.example.test', assign: vi.fn() };
        vi.stubGlobal('location', location);
        vi.stubGlobal('window', { location });
        const storage = installLocalStorageMock();
        const locks = installWebLockManagerMock();
        const own = 'https://own-address.example.test';
        const kept = 'https://kept-address.example.test:8443/happier';
        try {
            const home = await adoptHomeProfile({
                descriptor: { v: 1, homeServerIdentityId: 'srv_kept_certificate_home', revision: 1,
                    canonicalServerUrl: own + suffix, endpoints: [{ kind: 'https', url: own }] },
                source: 'url',
                descriptorAuthority: 'current_connection_observation',
                addressSelection: { serverIdentityId: 'srv_kept_certificate_home', enteredUrl: kept, canonicalServerUrl: own, useCanonical: false },
            });
            expect(home.homeConnectionDescriptor?.canonicalServerUrl).toBe(own + suffix);
            const saved = { kind: 'saved_profile' as const, profileRef: home.id };
            await expect(executeHomeAuthentication({
                request: { ...request, authority: { purpose: 'home', target: saved }, intendedHome: saved },
                loginWithCredentials: vi.fn(),
                returnTo: '/setup/wizard',
            })).resolves.toEqual({ kind: 'handled' });

            const start = new URL(String(location.assign.mock.calls[0]?.[0]));
            expect(start.origin + start.pathname).toBe(kept + '/v1/auth/mtls/start');
            const pending = await TokenStorage.readPendingExternalAuthStateForServerUrl(own, { serverId: home.id });
            expect(pending.value).toMatchObject({ provider: 'mtls', serverUrl: own, returnTo: '/setup/wizard' });
        } finally {
            locks.restore();
            storage.restore();
            vi.unstubAllGlobals();
            Platform.OS = originalOs;
        }
    });

    it.each([
        [401, 'mtls-required', 'certificate_required'],
        [404, 'Not found', 'method_off'],
        [403, 'not-eligible', 'account_not_eligible'],
    ])('returns the Home’s own refusal of a certificate sign-in to the sign-in step (%i %s)', async (status, error, reason) => {
        const originalOs = Platform.OS;
        Platform.OS = 'web';
        vi.stubGlobal('location', { origin: 'https://edge.example.test' });
        try {
            boundary.request.mockImplementation(async (input) => {
                if (String(input).endsWith('/v1/features')) {
                    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home_team' } } });
                }
                if (String(input).endsWith('/health')) return Response.json({});
                return Response.json({ error }, { status });
            });
            const outcome = await executeHomeAuthentication({ request, loginWithCredentials: vi.fn(), returnTo: '/' });
            expect(outcome).toEqual({ kind: 'certificate_failed', reason });
        } finally {
            vi.unstubAllGlobals();
            Platform.OS = originalOs;
        }
    });

    it.each(['accepted', 'refused', 'cancelled', 'local cancellation', 'Welcome closes during save', 'saving the certificate fails'] as const)(
        'uses the new gateway certificate for the intended Home login and settles it when %s', async decision => {
            const gateway = 'https://edge.example.test';
            boundary.approvedCertificateOrigin.current = gateway;
            boundary.trial.enabled = true;
            const controller = new AbortController();
            const releaseRequest = createDeferred<void>();
            const saveStarted = createDeferred<void>();
            const releaseSave = createDeferred<void>();
            const onAuthenticated = vi.fn();
            const closesDuringSave = decision === 'Welcome closes during save';
            retirePresentationNotice();
            const saveFailed = decision === 'saving the certificate fails';
            const accepted = decision === 'accepted' || closesDuringSave || saveFailed;
            if (closesDuringSave || saveFailed) {
                boundary.trial.beforeSave = async () => {
                    saveStarted.resolve();
                    await releaseSave.promise;
                    if (saveFailed) throw new Error('Secure storage unavailable');
                };
            }
            const login = vi.fn(async () => {
                expect(boundary.trial.saved).toBe('original');
                return { kind: decision === 'local cancellation' ? 'kept' as const : 'completed' as const };
            });
            const presented: string[] = [];
            boundary.request.mockImplementation(async (input, init) => {
                const url = new URL(String(input));
                if (url.pathname === '/v1/features') {
                    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home_team' } } });
                }
                if (url.pathname === '/health') return Response.json({});
                expect(url.pathname).toBe('/v1/auth/mtls');
                presented.push(new Headers(init?.headers).get(admissionHeader) ?? '');
                expect(boundary.trial.saved).toBe('original');
                if (decision === 'cancelled') await releaseRequest.promise;
                return decision === 'refused' ? Response.json({ error: 'not-eligible' }, { status: 403 })
                    : Response.json({ token: 'fixture-token' });
            });
            const screen = await renderScreen(createElement(ModalProvider));
            const options: ExecuteHomeAuthenticationOptions & { chooseAnotherCertificate: true } = {
                request, loginWithCredentials: login, returnTo: '/', signal: controller.signal, chooseAnotherCertificate: true,
                onAuthenticated,
            };
            let ongoing!: ReturnType<typeof executeHomeAuthentication>;
            await act(async () => { ongoing = executeHomeAuthentication(options); });
            try {
                await vi.waitFor(() => expect(screen.findHostByTestId('home-address-decision.choose-certificate')).not.toBeNull());
                await screen.pressByTestIdAsync('home-address-decision.choose-certificate');
                await vi.waitFor(() => expect(presented).toEqual(['staged']));
                if (decision === 'cancelled') await act(async () => {
                    controller.abort();
                    releaseRequest.resolve();
                });
                if (closesDuringSave || saveFailed) {
                    await saveStarted.promise;
                    expect(boundary.trial.saved).toBe('original');
                    controller.abort();
                    releaseSave.resolve();
                }
                const outcome = await ongoing;
                expect(presented).toEqual(['staged']);
                expect(boundary.startEndpoint).toHaveBeenCalledWith(gateway, 'staged');
                expect(boundary.trial.chosen).not.toBe('');
                expect(boundary.trial.saved).toBe(accepted && !saveFailed ? boundary.trial.chosen : 'original');
                expect(boundary.trial.cancelled).toEqual(accepted && !saveFailed ? [] : [boundary.trial.chosen]);
                expect(readPresentationNotice()).toEqual(saveFailed
                    ? expect.objectContaining({ key: 'home-sign-in-certificate-save', severity: 'warning' })
                    : null);
                expect(login).toHaveBeenCalledTimes(accepted || decision === 'local cancellation' ? 1 : 0);
                if (accepted) expect(onAuthenticated).toHaveBeenCalledExactlyOnceWith({
                    homeServerIdentityId: 'srv_home_team', credentials: { token: 'fixture-token' },
                });
                if (decision === 'refused') expect(outcome).toMatchObject({ kind: 'certificate_failed', reason: 'account_not_eligible', canChooseAnotherCertificate: true });
            } finally {
                controller.abort();
                releaseRequest.resolve();
                releaseSave.resolve();
                await ongoing;
                await screen.unmount();
                retirePresentationNotice();
            }
        },
    );

    it('continues a direct keyless certificate request through ordinary encrypted Account recovery', async () => {
        const originalOs = Platform.OS;
        Platform.OS = 'web';
        vi.stubGlobal('location', { origin: 'https://edge.example.test' });
        try {
            boundary.request.mockImplementation(async (input) => {
                if (String(input).endsWith('/v1/features')) {
                    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home_team' } } });
                }
                if (String(input).endsWith('/health')) return Response.json({});
                expect(String(input)).toBe('https://edge.example.test/v1/auth/mtls');
                return Response.json({ error: 'restore-required' }, { status: 409 });
            });
            const loginWithCredentials = vi.fn();
            const outcome = await executeHomeAuthentication({
                request, loginWithCredentials, returnTo: '/',
                transport: { runtimeOrigin: 'http://127.0.0.1:49152' },
            });
            expect(outcome).toEqual({ kind: 'certificate_failed', reason: 'restore_required' });
            expect(loginWithCredentials).not.toHaveBeenCalled();
            expect(boundary.openUrl).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
            Platform.OS = originalOs;
        }
    });

    it('signs in after the browser certificate chooser is open for more than 15 seconds', async () => {
        const originalOs = Platform.OS;
        Platform.OS = 'web';
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const caller = new AbortController();
        const loginWithCredentials = vi.fn().mockResolvedValue({ kind: 'completed' });
        const onAuthenticated = vi.fn();
        vi.stubGlobal('location', { origin: 'https://edge.example.test' });
        boundary.request.mockImplementation(async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/features')) {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home_team' } } });
            }
            if (url.endsWith('/health')) return Response.json({});
            return await new Promise((resolve, reject) => {
            const reply = setTimeout(() => resolve(Response.json({ token: 'certificate-token' })), 16_000);
            init?.signal?.addEventListener('abort', () => {
                clearTimeout(reply);
                reject(init.signal?.reason);
            }, { once: true });
            });
        });
        try {
            const signingIn = executeHomeAuthentication({
                request, loginWithCredentials, returnTo: '/', signal: caller.signal, onAuthenticated,
            });
            await vi.advanceTimersByTimeAsync(0);
            expect(boundary.request).toHaveBeenCalledWith(
                'https://edge.example.test/v1/auth/mtls', expect.objectContaining({ method: 'POST' }), expect.any(Function),
            );
            await vi.advanceTimersByTimeAsync(16_000);

            expect(await signingIn).toEqual({ kind: 'handled' });
            expect(loginWithCredentials).toHaveBeenCalledOnce();
            expect(onAuthenticated).toHaveBeenCalledWith({
                homeServerIdentityId: 'srv_home_team', credentials: { token: 'certificate-token' },
            });
        } finally {
            caller.abort();
            vi.useRealTimers();
            vi.unstubAllGlobals();
            Platform.OS = originalOs;
        }
    });

    it('keeps a native gateway certificate expiry distinct from an Account refusal', async () => {
        boundary.approvedCertificateOrigin.current = 'https://edge.example.test';
        boundary.certificatePreparationFailure.current = 'client_certificate_expired';
        const loginWithCredentials = vi.fn();
        await expect(executeHomeAuthentication({
            request,
            loginWithCredentials,
            returnTo: '/setup/wizard',
        })).resolves.toEqual({ kind: 'certificate_failed', reason: 'transport_failed', code: 'client_certificate_expired' });
        expect(boundary.request).not.toHaveBeenCalled();
        expect(boundary.openUrl).not.toHaveBeenCalled();
        expect(loginWithCredentials).not.toHaveBeenCalled();
    });

    it('can explicitly use the browser certificate at the approved gateway despite an available native binding', async () => {
        const gateway = 'https://certificate-gateway.example.test:8443/happier';
        boundary.approvedCertificateOrigin.current = new URL(gateway).origin;
        const gatewayTarget = {
            ...target,
            descriptor: { ...target.descriptor, endpoints: [{ kind: 'https' as const, url: gateway }] },
        };
        const loginWithCredentials = vi.fn();
        const onBrowserHandoff = vi.fn<(handoff: { cancel: () => Promise<void> }) => void>();
        const options = {
            request: {
                ...request, authority: { purpose: 'home' as const, target: gatewayTarget }, intendedHome: gatewayTarget,
                certificateSource: 'browser' as const,
            },
            transport: { runtimeOrigin: 'http://127.0.0.1:49152' },
            loginWithCredentials,
            onBrowserHandoff,
            returnTo: '/setup/wizard',
        };
        const result = await executeHomeAuthentication(options);
        expect(boundary.openUrl).toHaveBeenCalledOnce();
        expect(result).toEqual({ kind: 'handled' });
        const start = new URL(boundary.openUrl.mock.calls[0]![0]);
        expect(start.origin + start.pathname).toBe(gateway + '/v1/auth/mtls/start');
        expect(start.searchParams.get('returnTo')).toBe('happier:///mtls');
        const pending = await TokenStorage.readPendingExternalAuthStateForServerUrl(
            gateway, { serverId: target.descriptor.homeServerIdentityId },
        );
        expect(pending.value).toMatchObject({ provider: 'mtls', serverUrl: gateway, returnTo: '/setup/wizard' });
        expect(start.searchParams.get('proofHash'))
            .toBe(encodeHex(await digest('SHA-256', new TextEncoder().encode(pending.value!.proof!))).toLowerCase());
        expect(boundary.startEndpoint).not.toHaveBeenCalled();
        expect(boundary.request).not.toHaveBeenCalled();
        expect(loginWithCredentials).not.toHaveBeenCalled();
        await onBrowserHandoff.mock.calls[0]![0].cancel();
        expect((await TokenStorage.readPendingExternalAuthStateForServerUrl(
            gateway, { serverId: target.descriptor.homeServerIdentityId },
        )).value).toBeNull();
    });

    it('never sends the certificate chosen for a kept address to the address the Home names', async () => {
        const serverIdentityId = 'srv_kept_native_certificate';
        const named = 'https://named-native.example.test';
        const kept = `${named}:8443`;
        boundary.approvedCertificateOrigin.current = new URL(kept).origin;
        const home = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: serverIdentityId, revision: 1, canonicalServerUrl: named,
                endpoints: [{ kind: 'https', url: named }] },
            source: 'url',
            descriptorAuthority: 'current_connection_observation',
            addressSelection: { serverIdentityId, enteredUrl: kept, canonicalServerUrl: named, useCanonical: false },
        });
        const saved = { kind: 'saved_profile' as const, profileRef: home.id };
        const localEndpoint = 'http://127.0.0.1:49151';
        boundary.request.mockImplementation(async input => {
            const url = new URL(String(input));
            expect(url.origin).toBe(localEndpoint);
            if (url.pathname === '/v1/features') {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
            }
            if (url.pathname === '/health') return Response.json({});
            expect(url.pathname).toBe('/v1/auth/mtls');
            return Response.json({ error: 'restore-required' }, { status: 409 });
        });
        await expect(executeHomeAuthentication({
            request: { ...request, authority: { purpose: 'home', target: saved }, intendedHome: saved },
            loginWithCredentials: vi.fn(),
            returnTo: '/setup/wizard',
        })).resolves.toEqual({ kind: 'certificate_failed', reason: 'restore_required' });
        expect(boundary.startEndpoint).toHaveBeenCalledWith(kept, 'approved');
        expect(boundary.openUrl).not.toHaveBeenCalled();
    });

    it('rejects an explicit browser certificate choice when the approved gateway has a managed lock', async () => {
        await setManagedGrants('https://edge.example.test');
        const options = {
            request: { ...request, certificateSource: 'browser' as const },
            loginWithCredentials: vi.fn(),
            returnTo: '/setup/wizard',
        };
        await expect(executeHomeAuthentication(options)).resolves.toEqual({
            kind: 'certificate_failed', reason: 'transport_failed', code: 'client_certificate_locked',
        });
        expect(boundary.openUrl).not.toHaveBeenCalled();
        expect(boundary.startEndpoint).not.toHaveBeenCalled();
        expect(boundary.request).not.toHaveBeenCalled();
    });

    it.each([
        { entry: 'Home', teamAdmission: undefined },
        { entry: 'Team', teamAdmission: { teamId: 'team-one', origin: 'home' as const } },
    ])('uses the approved native HTTPS gateway for $entry sign-in when sync uses Iroh', async ({ teamAdmission }) => {
        const gateway = 'https://certificate-gateway.example.test:8443/happier';
        const certificateLoopback = 'http://127.0.0.1:49151/happier';
        boundary.approvedCertificateOrigin.current = new URL(gateway).origin;
        const homeId = 'srv_native_certificate_home';
        const nativeTarget = {
            ...target,
            descriptor: {
                ...target.descriptor,
                homeServerIdentityId: homeId,
                endpoints: [{ kind: 'https' as const, url: gateway }],
            },
        };
        boundary.request.mockImplementation(async (input, init) => {
            const url = String(input);
            expect(url.startsWith(`${certificateLoopback}/`)).toBe(true);
            const headers = new Headers(init?.headers);
            expect(headers.get('authorization')).toBeNull();
            expect(headers.get('x-happier-home-client-certificate-admission')).toBe('local-certificate-admission');
            if (url === `${certificateLoopback}/v1/features`) {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
            }
            if (url === `${certificateLoopback}/health`) return Response.json({});
            expect(url).toBe(`${certificateLoopback}/v1/auth/mtls`);
            expect(init?.method).toBe('POST');
            expect(JSON.parse(String(init?.body))).toEqual(teamAdmission ? { teamId: teamAdmission.teamId } : {});
            return Response.json({ error: 'restore-required' }, { status: 409 });
        });
        const loginWithCredentials = vi.fn();
        const result = await executeHomeAuthentication({
            request: {
                ...request,
                authority: { purpose: 'home', target: nativeTarget },
                intendedHome: nativeTarget,
            },
            transport: { runtimeOrigin: 'http://127.0.0.1:49152' },
            loginWithCredentials,
            teamAdmission,
            returnTo: '/setup/wizard',
        });

        expect(result).toEqual({ kind: 'certificate_failed', reason: 'restore_required' });
        expect(boundary.startEndpoint).toHaveBeenCalledWith(new URL(gateway).origin, 'approved');
        expect(boundary.request).toHaveBeenCalledWith(`${certificateLoopback}/v1/auth/mtls`, expect.anything(), expect.any(Function));
        expect(boundary.openUrl).not.toHaveBeenCalled();
        expect(loginWithCredentials).not.toHaveBeenCalled();
    });

    it('keeps restored Home certificate enrollment on its approved HTTPS gateway when sync uses Iroh', async () => {
        const gateway = 'https://certificate-gateway.example.test:8443/happier';
        const certificateLoopback = 'http://127.0.0.1:49151/happier';
        boundary.approvedCertificateOrigin.current = new URL(gateway).origin;
        const homeId = 'srv_native_certificate_home';
        const nativeTarget = {
            ...target,
            descriptor: {
                ...target.descriptor,
                homeServerIdentityId: homeId,
                endpoints: [{ kind: 'https' as const, url: gateway }],
            },
        };
        const keyedAction = { id: 'provision', mode: 'keyed' } as const;
        boundary.request.mockImplementation(async (input, init) => {
            const url = String(input);
            expect(url.startsWith(`${certificateLoopback}/`)).toBe(true);
            const headers = new Headers(init?.headers);
            expect(headers.get('authorization')).toBeNull();
            expect(headers.get('x-happier-home-client-certificate-admission')).toBe('local-certificate-admission');
            if (url === `${certificateLoopback}/v1/features`) {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
            }
            if (url === `${certificateLoopback}/health`) return Response.json({});
            expect(url).toBe(`${certificateLoopback}/v1/auth/mtls`);
            expect(init?.method).toBe('POST');
            expect(JSON.parse(String(init?.body))).toMatchObject({ purpose: 'mtls_account_enrollment' });
            return Response.json({ error: 'restore-required' }, { status: 409 });
        });
        const loginWithCredentials = vi.fn();
        const result = await executeHomeAuthentication({
            request: {
                ...request,
                method: { id: 'mtls', enabledActions: [keyedAction] },
                action: keyedAction,
                authority: { purpose: 'home', target: nativeTarget },
                intendedHome: nativeTarget,
            },
            transport: { runtimeOrigin: 'http://127.0.0.1:49152' },
            loginWithCredentials,
            returnTo: '/setup/wizard',
        });

        expect(result).toEqual({ kind: 'certificate_failed', reason: 'restore_required' });
        expect(boundary.startEndpoint).toHaveBeenCalledWith(new URL(gateway).origin, 'approved');
        expect(boundary.request).toHaveBeenCalledWith(`${certificateLoopback}/v1/auth/mtls`, expect.anything(), expect.any(Function));
        expect(boundary.openUrl).not.toHaveBeenCalled();
        expect(loginWithCredentials).not.toHaveBeenCalled();
    });

    it('uses the locked managed grant for native Home sign-in', async () => {
        await setManagedGrants('https://edge.example.test');
        boundary.request.mockImplementation(async (input, init) => {
            expect(new Headers(init?.headers).get(admissionHeader)).toBe('home-grant');
            switch (String(input)) {
                case 'http://127.0.0.1:49151/v1/features':
                    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home_team' } } });
                case 'http://127.0.0.1:49151/health':
                    return Response.json({});
                default:
                    expect(String(input)).toBe('http://127.0.0.1:49151/v1/auth/mtls');
                    return Response.json({ error: 'restore-required' }, { status: 409 });
            }
        });

        await expect(executeHomeAuthentication({ request, loginWithCredentials: vi.fn(), returnTo: '/', automatic: true }))
            .resolves.toEqual({ kind: 'certificate_failed', reason: 'restore_required' });
        expect(boundary.openUrl).not.toHaveBeenCalled();
    });

    it.each([
        { port: '', expectedOrigin: 'http://127.0.0.1:49151', grant: 'home-grant' },
        { port: ':8443', expectedOrigin: 'https://home.example.test:8443', grant: null },
    ])('prepares the Team browser handoff with only the exact Home grant ($expectedOrigin)', async ({ port, expectedOrigin, grant }) => {
        const home = target.descriptor.canonicalServerUrl;
        await setManagedGrants(home);
        await executeHomeAuthentication({
            request,
            transport: { runtimeOrigin: home + port },
            loginWithCredentials: vi.fn(),
            returnTo: '/teams/team-1/sign-in?target=srv_home_team',
            teamAdmission: { teamId: 'team-1', invitationToken: 'invitation', origin: 'home' },
        });

        if (grant) expect(boundary.startEndpoint).toHaveBeenCalledWith(home, grant);
        else expect(boundary.startEndpoint).not.toHaveBeenCalled();
        const start = boundary.request.mock.calls.find(([url]) => String(url).endsWith('/v1/auth/mtls/start'));
        expect(start).toBeDefined();
        expect(String(start?.[0])).toBe(`${expectedOrigin}/v1/auth/mtls/start`);
        expect(new Headers(start?.[1]?.headers).get(admissionHeader)).toBe(grant);
        expect(boundary.openUrl).toHaveBeenCalledWith('https://edge.example.test/v1/auth/mtls/start/browser?reference=opaque');
    });

    it('carries Home admission into scheduled enrollment after a Home OAuth return', async () => {
        const service = 'https://oauth-home.example.test';
        const serverId = 'srv_oauth_managed_home';
        await seedPersistedHomeProfilesForTests({ profiles: [{
            id: serverId, serverIdentityId: serverId, serverUrl: service, canonicalServerUrl: service,
            name: 'OAuth Home', createdAt: 1, updatedAt: 1, lastUsedAt: 1,
        }], activeServerId: serverId });
        await setManagedGrants(service);
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account' })), 'base64url')}.signature`;
        const credentials = { token, secret: encodeBase64(new Uint8Array(32).fill(1), 'base64url') };
        expect(await TokenStorage.setCredentialsForServerUrl(service, { serverId }, credentials)).toBe(true);
        expect(await TokenStorage.getCredentialsForServerUrl(service, { serverId })).toMatchObject(credentials);
        boundary.request.mockResolvedValue(Response.json({
            error: 'recipient_key_unavailable', reason: 'encryption_inconsistent',
        }, { status: 409 }));
        const home = { endpointUrl: service, canonicalServerUrl: service, serverId, serverIdentityId: serverId };
        const close = vi.fn(async () => {});
        scheduleCreatedAccountPqEnrollment(home, token, async () => {
            const acquired = await acquireAccountServiceAuthTransport({ ...home, certificateScope: 'home' }, { runtimeOrigin: service });
            expect(acquired.transport.certificateEndpoint?.bindingId).toBe('home-grant');
            return { transport: acquired.transport, close: async () => { await acquired.close(); await close(); } };
        });

        await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
        const patch = boundary.request.mock.calls.find(([url, init]) =>
            String(url).endsWith('/v1/account/encryption') && init?.method === 'PATCH');
        expect(patch).toBeDefined();
        expect(String(patch?.[0])).toBe('http://127.0.0.1:49151/v1/account/encryption');
        expect(new Headers(patch?.[1]?.headers).get(admissionHeader)).toBe('home-grant');
    });

    it('prepares Team mTLS, stores only opaque Team custody, and opens the safe server URL', async () => {
        const onExternalAuthStarted = vi.fn();
        const onAuthenticated = vi.fn();
        const gateway = 'https://edge.example.test:8443/happier';
        const preparedPath = '/v1/auth/mtls/start?admissionReference=mtls-admission-1';
        boundary.request.mockResolvedValueOnce(Response.json({
            startUrl: preparedPath, admissionReference: 'mtls-admission-1',
        }));
        const gatewayTarget = {
            ...target,
            descriptor: { ...target.descriptor, endpoints: [{ kind: 'https' as const, url: gateway }] },
        };

        await executeHomeAuthentication({
            request: { ...request, authority: { purpose: 'home', target: gatewayTarget }, intendedHome: gatewayTarget },
            loginWithCredentials: vi.fn(),
            returnTo: '/teams/team-1/sign-in?target=srv_home_team',
            teamAdmission: { teamId: 'team-1', invitationToken: 'invitation-secret', origin: 'home' },
            onAuthenticated,
            onExternalAuthStarted,
        });

        expect(boundary.request).toHaveBeenCalledWith(`${gateway}/v1/auth/mtls/start`, expect.objectContaining({
            method: 'POST',
            body: expect.any(String),
        }), expect.any(Function));
        const teamStart = JSON.parse(String(boundary.request.mock.calls[0]?.[1]?.body));
        expect(teamStart).toEqual({
            returnTo: 'happier:///mtls',
            proofHash: expect.stringMatching(/^[0-9a-f]{64}$/),
            teamId: 'team-1',
            admission: { kind: 'team_invitation', token: 'invitation-secret' },
        });
        for (const [, init] of boundary.request.mock.calls) {
            expect(new Headers(init?.headers).has('authorization')).toBe(false);
        }
        const pending = await TokenStorage.readPendingExternalAuthStateForServerUrl(
            gateway, { serverId: credentialTarget.serverId },
        );
        expect(pending).toEqual({
            value: {
                provider: 'mtls',
                proof: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
                ...credentialTarget,
                serverUrl: gateway,
                teamContinuation: {
                    v: 1,
                    purpose: 'team_admission',
                    admissionReference: 'mtls-admission-1',
                    teamId: 'team-1',
                    homeServerIdentityId: 'srv_home_team',
                    destination: { kind: 'team_sign_in', teamId: 'team-1' },
                },
            },
            serverMismatch: false,
        });
        expect(JSON.stringify(pending)).not.toContain('invitation-secret');
        expect(teamStart.proofHash).toBe(encodeHex(await digest('SHA-256', new TextEncoder().encode(pending.value!.proof!))).toLowerCase());
        expect(String(boundary.openUrl.mock.calls[0]?.[0])).not.toContain(pending.value!.proof!);
        expect(boundary.openUrl).toHaveBeenCalledWith(`${gateway}${preparedPath}`);
        expect(onExternalAuthStarted).toHaveBeenCalledTimes(1);
        expect(onAuthenticated).not.toHaveBeenCalled();
    });

    it.each([
        { label: 'default', scheme: undefined, callbackUrl: 'happier:///mtls' },
        { label: 'configured', scheme: 'happier-dev', callbackUrl: 'happier-dev:///mtls' },
    ])('binds the ordinary Home GET handoff to its private initiator proof with the $label app scheme', async ({ scheme, callbackUrl }) => {
        boundary.environment.scheme = scheme;
        const onExternalAuthStarted = vi.fn();
        const onAuthenticated = vi.fn();

        await executeHomeAuthentication({
            request,
            loginWithCredentials: vi.fn(),
            returnTo: '/setup/wizard',
            onAuthenticated,
            onExternalAuthStarted,
        });

        expect(boundary.request).not.toHaveBeenCalled();
        const pending = await TokenStorage.readPendingExternalAuthStateForServerUrl(
            credentialTarget.serverUrl, { serverId: credentialTarget.serverId },
        );
        expect(pending).toEqual({
            value: { provider: 'mtls', ...credentialTarget, returnTo: '/setup/wizard', proof: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) },
            serverMismatch: false,
        });
        const start = new URL(String(boundary.openUrl.mock.calls[0]?.[0]));
        expect(start.origin + start.pathname).toBe('https://edge.example.test/v1/auth/mtls/start');
        expect(start.searchParams.get('returnTo')).toBe(callbackUrl);
        expect(start.searchParams.get('proofHash'))
            .toBe(encodeHex(await digest('SHA-256', new TextEncoder().encode(pending.value!.proof!))).toLowerCase());
        expect(start.href).not.toContain(pending.value!.proof!);
        expect(onExternalAuthStarted).toHaveBeenCalledOnce();
        expect(onAuthenticated).not.toHaveBeenCalled();
    });

    it('hands Home certificate sign-in to the system browser in the installed Tauri app', async () => {
        const os = Object.getOwnPropertyDescriptor(Platform, 'OS');
        const invoke = vi.fn(createDesktopSecureStorageBoundary().invoke);
        const onExternalAuthStarted = vi.fn();
        const onBrowserHandoff = vi.fn<(handoff: { cancel: () => Promise<void> }) => void>();
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
        const storage = installLocalStorageMock();
        const locks = installWebLockManagerMock();
        try {
            await executeHomeAuthentication({
                request,
                loginWithCredentials: vi.fn(),
                returnTo: '/setup/wizard',
                onExternalAuthStarted,
                onBrowserHandoff,
            });

            expect(boundary.request).not.toHaveBeenCalled();
            const pending = await TokenStorage.readPendingExternalAuthStateForServerUrl(
                credentialTarget.serverUrl, { serverId: credentialTarget.serverId },
            );
            expect(pending).toEqual({
                value: { provider: 'mtls', ...credentialTarget, returnTo: '/setup/wizard', desktopAttemptId: expect.any(String), proof: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) },
                serverMismatch: false,
            });
            const openCall = invoke.mock.calls.find(([command]) => command === 'plugin:opener|open_url');
            const start = new URL(String(openCall?.[1]?.url));
            expect(start.origin + start.pathname).toBe('https://edge.example.test/v1/auth/mtls/start');
            expect(start.searchParams.get('proofHash'))
                .toBe(encodeHex(await digest('SHA-256', new TextEncoder().encode(pending.value!.proof!))).toLowerCase());
            const callback = new URL(start.searchParams.get('returnTo') ?? '');
            expect(callback.protocol + callback.pathname).toBe('happier:/mtls');
            expect(callback.searchParams.get('desktopAttemptId')).toBe(pending.value?.desktopAttemptId);
            expect(onExternalAuthStarted).toHaveBeenCalledOnce();
            expect(onBrowserHandoff).toHaveBeenCalledOnce();
            await onBrowserHandoff.mock.calls[0][0].cancel();
            expect((await TokenStorage.readPendingExternalAuthStateForServerUrl(
                credentialTarget.serverUrl, { serverId: credentialTarget.serverId },
            )).value).toBeNull();
        } finally {
            locks.restore();
            storage.restore();
            if (os) Object.defineProperty(Platform, 'OS', os);
            vi.unstubAllGlobals();
        }
    });

    it('hands a Team certificate invitation to the system browser in the installed Tauri app', async () => {
        const os = Object.getOwnPropertyDescriptor(Platform, 'OS');
        const invoke = vi.fn(createDesktopSecureStorageBoundary().invoke);
        const onExternalAuthStarted = vi.fn();
        const onBrowserHandoff = vi.fn<(handoff: { cancel: () => Promise<void> }) => void>();
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
        const storage = installLocalStorageMock();
        const locks = installWebLockManagerMock();
        try {
            await executeHomeAuthentication({
                request,
                loginWithCredentials: vi.fn(),
                returnTo: '/setup/wizard',
                onExternalAuthStarted,
                onBrowserHandoff,
                teamAdmission: { teamId: 'team-1', invitationToken: 'invitation-secret', origin: 'home' },
            });

            const prepare = boundary.request.mock.calls.find(([url]) => String(url).endsWith('/v1/auth/mtls/start'));
            expect(prepare).toBeDefined();
            const body = JSON.parse(String(prepare?.[1]?.body));
            expect(body).toMatchObject({ teamId: 'team-1', admission: { kind: 'team_invitation', token: 'invitation-secret' } });
            expect(new Headers(prepare?.[1]?.headers).has('Authorization')).toBe(false);
            const pending = await TokenStorage.readPendingExternalAuthStateForServerUrl(
                credentialTarget.serverUrl, { serverId: credentialTarget.serverId },
            );
            expect(pending.value).toMatchObject({
                provider: 'mtls',
                ...credentialTarget,
                desktopAttemptId: expect.any(String),
                proof: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
                teamContinuation: { purpose: 'team_admission', teamId: 'team-1', admissionReference: 'mtls-admission-1' },
            });
            const openCall = invoke.mock.calls.find(([command]) => command === 'plugin:opener|open_url');
            expect(openCall?.[1]?.url).toBe('https://edge.example.test/v1/auth/mtls/start/browser?reference=opaque');
            const callback = new URL(body.returnTo);
            expect(callback.protocol + callback.pathname).toBe('happier:/mtls');
            expect(callback.searchParams.get('desktopAttemptId')).toBe(pending.value?.desktopAttemptId);
            expect(body.proofHash)
                .toBe(encodeHex(await digest('SHA-256', new TextEncoder().encode(pending.value!.proof!))).toLowerCase());
            expect(onExternalAuthStarted).toHaveBeenCalledOnce();
            expect(onBrowserHandoff).toHaveBeenCalledOnce();
            await onBrowserHandoff.mock.calls[0][0].cancel();
            expect((await TokenStorage.readPendingExternalAuthStateForServerUrl(
                credentialTarget.serverUrl, { serverId: credentialTarget.serverId },
            )).value).toBeNull();
        } finally {
            locks.restore();
            storage.restore();
            if (os) Object.defineProperty(Platform, 'OS', os);
            vi.unstubAllGlobals();
        }
    });
});

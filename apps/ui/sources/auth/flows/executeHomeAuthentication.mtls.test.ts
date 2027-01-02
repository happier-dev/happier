import { createDirectoryEnrollmentFixture } from '@/dev/testkit/fixtures/directoryEnrollment';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Platform } from 'react-native';
import { createElement, type ComponentProps } from 'react';
import { act } from 'react-test-renderer';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { Modal, ModalProvider } from '@/modal';
import { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import { MtlsDirectSignInInputV1Schema } from '@happier-dev/protocol/auth/accountAdmission';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { createMtlsAccountEnrollmentContinuationV1, KeyChallengeV2IssueRequestSchema } from '@happier-dev/protocol/auth/keyChallenge';
import { describeAccountServiceCertificateError, describeAccountServiceCertificateOutcomeFailure, launchAccountServiceCertificateAuthentication } from '@/components/account/auth/accountServiceAuthenticationActions';
import { t } from '@/text';
import type { ExecuteHomeAuthenticationOptions } from './executeHomeAuthentication';
import { encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';
import { digest } from '@/platform/digest';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';

import { beginAccountDirectoryCertificateSignIn, completeAccountDirectoryCertificateReturn } from '@/auth/accountDirectory/accountDirectoryCertificateSignIn';
import {
    accountDirectoryAuthClient, acquireAccountServiceAuthTransport, createVerifiedAccountServiceAuthority,
    type VerifiedAccountServiceAuthority,
} from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { buildServerFeaturesResponse } from '@/hooks/server/serverFeaturesTestUtils';
import { initializeMobileOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY, TokenStorage } from '@/auth/storage/tokenStorage';
import { disposeIrohHomeTunnelRuntime, getIrohHomeTunnelRuntime } from '@/sync/runtime/nativeIrohTunnels/runtime';
import { adoptHomeProfile, clearTabActiveServerId, removeServerProfile, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import type { RuntimeFetch } from '@/utils/system/runtimeFetch';
import type { HomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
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
        otherCertificate: new Map<string, string>(),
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
            if (origin !== boundary.approvedCertificateOrigin.current && !boundary.otherCertificate.has(origin)) return null;
            return { status: 'available', locked: false, managed: !boundary.trial.enabled, label: 'Original', issuer: null, expiresAt: null };
        },
        async prepareBinding(origin: string, attempt?: string) {
            if (attempt) return { status: 'ready', bindingId: 'staged' };
            if (boundary.certificatePreparationFailure.current) {
                return { status: 'failed', code: boundary.certificatePreparationFailure.current };
            }
            const other = boundary.otherCertificate.get(origin);
            if (other) return { status: 'ready', bindingId: other };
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
        boundary.otherCertificate.clear();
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

    const serviceOrigin = 'https://accounts.example.test:8443';
    const serviceEndpoint = serviceOrigin + '/accounts';

    function directoryIntent(serverIdentityId: string) {
        const capability = {
            version: 1, homeDirectory: true, homeEnrollment: true,
            homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) },
        } as const;
        const service: VerifiedAccountServiceAuthority = {
            endpointUrl: serviceEndpoint, canonicalServerUrl: serviceEndpoint, serverIdentityId, capability,
            snapshot: { status: 'ready', features: buildServerFeaturesResponse() },
        };
        return { service, intent: { kind: 'refresh' }, returnTo: '/homes/sign-in' } as const;
    }

    it.each(['declined', 'automatic', 'identity mismatch at start', 'identity mismatch at return',
        'native certificate', 'desktop', 'cancelled choice', 'browser identity guard', 'locked address', 'strict service', 'unreadable gateway'] as const)(
        'honors the Account Service certificate address when %s', async decision => {
            const serverIdentityId = 'srv_directory_' + decision.replaceAll(' ', '_');
            const { service, intent, returnTo } = directoryIntent(serverIdentityId);
            const gateway = 'https://account-cert.example.test:8443/certificate';
            const features = service.snapshot.features;
            const authority = {
                ...service,
                snapshot: { status: 'ready' as const, features: {
                    ...features,
                    homeConnectionDescriptor: {
                        v: 1 as const, revision: 1, homeServerIdentityId: serverIdentityId,
                        canonicalServerUrl: serviceEndpoint, endpoints: [{ kind: 'https' as const, url: gateway }],
                    },
                } },
            };
            const expected = { endpoint: serviceEndpoint, serverIdentityId };
            const confirm = vi.mocked(Modal.confirm);
            confirm.mockClear();
            const contacts: string[] = [];
            let identityChanged = decision === 'identity mismatch at start';
            const desktop = decision === 'desktop' ? vi.fn(createDesktopSecureStorageBoundary().invoke) : null;
            const os = Object.getOwnPropertyDescriptor(Platform, 'OS');
            if (desktop) {
                Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
                vi.stubGlobal('__TAURI_INTERNALS__', { invoke: desktop });
            }
            const storage = desktop ? installLocalStorageMock() : undefined;
            const locks = desktop ? installWebLockManagerMock() : undefined;
            try {
                if (decision === 'native certificate') boundary.approvedCertificateOrigin.current = new URL(gateway).origin;
                if (decision === 'locked address') {
                    boundary.managed.raw = JSON.stringify({
                        schemaVersion: 4, organization: 'Example', accountService: { url: serviceEndpoint, locked: true },
                    });
                    boundary.managed.changed?.();
                    await initializeMobileOrganizationPolicy();
                }
                if (decision !== 'automatic') confirm.mockImplementationOnce(async (_title, body) => {
                    expect(body).toBe(t('homesJourneys.certificate.service.gatewayQuestionBody', { address: gateway }));
                    expect(contacts).toEqual([]);
                    return decision !== 'declined';
                });
                boundary.request.mockImplementation(async (requestUrl, init) => {
                    const url = new URL(String(requestUrl));
                    contacts.push(url.href);
                    if (url.pathname.endsWith('/health')) return Response.json({});
                    if (decision === 'unreadable gateway' && url.href === gateway + '/v1/features') {
                        return new Response(null, { status: 404 });
                    }
                    if (decision === 'browser identity guard' && url.pathname.endsWith('/v1/features')) {
                        return new Response(null, { status: 400 });
                    }
                    if (decision === 'strict service' && url.href === serviceEndpoint + '/v1/features') {
                        return new Response('No required SSL certificate was sent', {
                            status: 400, headers: { 'content-type': 'text/html' },
                        });
                    }
                    if (url.pathname.endsWith('/v1/features')) return Response.json({
                        ...features,
                        capabilities: { ...features.capabilities,
                            serverIdentity: { serverIdentityId: identityChanged ? 'srv_different_service' : serverIdentityId },
                        },
                    });
                    if (decision === 'cancelled choice' && url.pathname.endsWith('/v1/auth/mtls/claim')) {
                        return Response.json({ error: 'keyed-authentication-required' }, { status: 403 });
                    }
                    expect(decision).toBe('native certificate');
                    expect(url.pathname.endsWith('/v1/auth/mtls')).toBe(true);
                    expect(new Headers(init?.headers).get(admissionHeader)).toBe('local-certificate-admission');
                    return Response.json({ success: true, token: 'native-directory-fixture' });
                });
                const start = () => beginAccountDirectoryCertificateSignIn({ service: authority, intent, returnTo });
                if (decision === 'automatic') {
                    const result = await launchAccountServiceCertificateAuthentication({
                        authority, intent, returnTo, automatic: true, authenticationActions: [],
                        execution: { kind: 'mtls', action: 'login' },
                    });
                    expect(result).toMatchObject({
                        kind: 'failed',
                        presentation: { body: t('homesJourneys.certificate.service.gatewayElsewhere', { address: gateway }) },
                    });
                    expect(confirm).not.toHaveBeenCalled();
                    expect(contacts).toEqual([]);
                } else if (decision === 'declined') {
                    await expect(start()).resolves.toMatchObject({ kind: 'cancelled' });
                    expect(contacts).toEqual([]);
                } else if (decision === 'locked address') {
                    await expect(start()).rejects.toMatchObject({ code: 'organization_policy_locked' });
                    expect(contacts).toEqual([]);
                } else if (decision === 'identity mismatch at start') {
                    await expect(start()).rejects.toMatchObject({ code: 'identity-changed' });
                    expect(contacts).toEqual([gateway + '/v1/features']);
                } else if (decision === 'unreadable gateway') {
                    const failure = await start().catch((error: unknown) => error);
                    expect(failure).toMatchObject({ message: 'Could not verify the Account Service' });
                    expect(describeAccountServiceCertificateError(failure).body)
                        .not.toBe(t('settingsAccount.certificateElsewhereSummary'));
                    expect(contacts).toEqual([gateway + '/v1/features']);
                    expect(await TokenStorage.getPendingAccountDirectoryAuth(expected)).toBeNull();
                } else if (decision === 'native certificate') {
                    await expect(start()).resolves.toMatchObject({
                        kind: 'authenticated', destination: { params: { accountServiceEndpoint: serviceEndpoint } },
                    });
                    expect(boundary.startEndpoint).toHaveBeenCalledWith(
                        new URL(gateway).origin, 'approved',
                    );
                } else if (desktop) {
                    const onBrowserHandoff = vi.fn<(handoff: { cancel: () => Promise<void> }) => void>();
                    await expect(launchAccountServiceCertificateAuthentication({
                        authority, intent, returnTo, authenticationActions: [], onBrowserHandoff,
                        execution: { kind: 'mtls', action: 'login' },
                    })).resolves.toEqual({ kind: 'opened' });
                    const open = desktop.mock.calls.find(([command]) => command === 'plugin:opener|open_url');
                    const url = new URL(String(open?.[1]?.url));
                    expect(url.origin + url.pathname).toBe(gateway + '/v1/auth/mtls/start');
                    expect(new URL(url.searchParams.get('returnTo')!).searchParams.get('desktopAttemptId')).toBe(
                        (await TokenStorage.getPendingAccountDirectoryAuth(expected))?.desktopAttemptId,
                    );
                    await onBrowserHandoff.mock.calls[0][0].cancel();
                } else {
                    const started = await start();
                    if (started.kind !== 'browser') throw new Error('Expected browser start');
                    identityChanged = decision === 'identity mismatch at return';
                    const browserStart = new URL(started.url);
                    const callback = new URL(browserStart.searchParams.get('returnTo')!);
                    if (decision === 'browser identity guard') {
                        expect(browserStart.searchParams.get('expectedHomeServerIdentityId')).toBe(serverIdentityId);
                    }
                    const choose = vi.fn(async () => null);
                    const returned = completeAccountDirectoryCertificateReturn({
                        ...Object.fromEntries(callback.searchParams),
                        ...(decision === 'browser identity guard' ? { error: 'different-home' } : { code: 'directory-callback-fixture' }),
                    }, undefined, undefined, choose);
                    if (decision === 'browser identity guard') {
                        await expect(returned).rejects.toMatchObject({ code: 'identity-changed' });
                        expect(contacts).toEqual([gateway + '/v1/features']);
                    } else if (identityChanged) {
                        await expect(returned).rejects.toMatchObject({ code: 'identity-changed' });
                        expect(contacts).toEqual([gateway + '/v1/features', serviceEndpoint + '/v1/features']);
                        expect(choose).not.toHaveBeenCalled();
                    } else if (decision === 'strict service') {
                        const failure: unknown = await returned.catch((error: unknown) => error);
                        expect(failure).toMatchObject({ code: 'client_certificate_required' });
                        expect(describeAccountServiceCertificateError(failure)).toEqual({
                            title: t('homesJourneys.certificate.service.requiredTitle'),
                            body: t('homesJourneys.certificate.service.requiredBody'),
                        });
                        expect(contacts).toEqual([gateway + '/v1/features', serviceEndpoint + '/v1/features']);
                        expect(choose).not.toHaveBeenCalled();
                    } else {
                        await expect(returned).resolves.toMatchObject({ kind: 'cancelled' });
                        expect(choose).toHaveBeenCalledOnce();
                    }
                }
                expect(await TokenStorage.getPendingAccountDirectoryAuth(expected)).toBeNull();
            } finally {
                confirm.mockReset();
                locks?.restore();
                storage?.restore();
                if (desktop) {
                    if (os) Object.defineProperty(Platform, 'OS', os);
                    vi.unstubAllGlobals();
                }
            }
        },
    );

    it.each(['accepted', 'refused', 'cancelled', 'redirected', 'older server'] as const)(
        'uses the approved service certificate and the directory purpose when %s', async decision => {
            const serverIdentityId = `srv_directory_cert_${decision.replace(' ', '-')}`;
            const input = directoryIntent(serverIdentityId);
            const storageTarget = { endpoint: serviceEndpoint, serverIdentityId };
            const controller = new AbortController();
            const claimStarted = createDeferred<void>();
            const releaseRequest = createDeferred<void>();
            const grants: Array<string | null> = [];
            boundary.approvedCertificateOrigin.current = 'https://edge.example.test';
            boundary.otherCertificate.set(serviceOrigin, 'directory-grant');
            boundary.request.mockImplementation(async (requestUrl, init) => {
                const url = new URL(String(requestUrl));
                if (url.pathname.endsWith('/v1/features')) {
                    const identity = url.pathname.startsWith('/accounts/') ? serverIdentityId : 'srv_home_team';
                    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: identity } } });
                }
                if (url.pathname.endsWith('/health')) return Response.json({});
                const certificate = new Headers(init?.headers).get(admissionHeader);
                grants.push(certificate);
                if (url.pathname === '/v1/auth/mtls') return Response.json({ error: 'restore-required' }, { status: 409 });
                expect(url.pathname).toBe('/accounts/v1/auth/mtls');
                expect(JSON.parse(String(init?.body)).credentialKind).toBe('account_directory');
                expect(JSON.parse(String(init?.body)).provisionPlain).toBeUndefined();
                expect(init?.redirect).toBe('manual');
                claimStarted.resolve();
                if (decision === 'cancelled') await releaseRequest.promise;
                if (decision === 'refused') return Response.json({ error: 'not-eligible' }, { status: 403 });
                if (decision === 'redirected') {
                    return new Response(null, { status: 302, headers: { location: serviceOrigin + '/other/v1/auth/mtls' } });
                }
                if (decision === 'older server') return Response.json({ error: 'invalid-step-up-request' }, { status: 400 });
                return Response.json({ success: true, token: 'directory-fixture' });
            });
            await executeHomeAuthentication({ request, loginWithCredentials: vi.fn(), returnTo: '/' });
            const answer = beginAccountDirectoryCertificateSignIn({ ...input, signal: controller.signal });
            if (decision === 'cancelled') {
                const observed = answer.then(
                    () => new Error('Sign-in completed before it could be cancelled'),
                    error => error,
                );
                const started = await Promise.race([claimStarted.promise.then(() => true), observed]);
                if (started !== true) throw started;
                controller.abort();
                releaseRequest.resolve();
                expect(await observed).toMatchObject({ name: 'AbortError' });
            } else if (decision === 'redirected') {
                await expect(answer).rejects.toMatchObject({ name: 'CredentialRequestRedirectError' });
            } else if (decision === 'refused' || decision === 'older server') {
                await expect(answer).rejects.toMatchObject({ code: decision === 'refused' ? 'not-eligible' : 'method-off' });
            } else {
                await expect(answer).resolves.toMatchObject({ kind: 'authenticated',
                    destination: { pathname: '/homes/sign-in', params: { accountServiceEndpoint: serviceEndpoint, accountServiceIdentity: serverIdentityId } },
                });
            }
            expect(grants).toEqual(['local-certificate-admission', 'directory-grant']);
            expect(Boolean(await TokenStorage.accountDirectoryAuthCredentials.get(storageTarget))).toBe(decision === 'accepted');
            expect(await TokenStorage.getPendingAccountDirectoryAuth(storageTarget)).toBeNull();
            expect(await TokenStorage.getCredentialsForServerUrl(serviceEndpoint, { serverId: serverIdentityId })).toBeNull();
        },
    );

    it('redeems a browser return only at the initiating service after changing the active Home', async () => {
        const serverIdentityId = 'srv_directory_cert_browser';
        const input = directoryIntent(serverIdentityId);
        const firstHome = await adoptHomeProfile({
            descriptor: target.descriptor, source: 'url', descriptorAuthority: 'current_connection_observation',
        });
        try {
            const started = await beginAccountDirectoryCertificateSignIn(input);
            if (started.kind !== 'browser') throw new Error('Browser certificate sign-in did not start');
            const startUrl = new URL(started.url);
            expect(startUrl.origin).toBe(serviceOrigin);
            expect(startUrl.pathname).toBe('/accounts/v1/auth/mtls/start');
            expect(startUrl.searchParams.get('purpose')).toBe('account_directory');
            const returnUrl = new URL(startUrl.searchParams.get('returnTo')!);
            const params = Object.fromEntries(returnUrl.searchParams);
            await setActiveServerId(firstHome.id, { scope: 'tab' });
            boundary.request.mockImplementation(async (requestUrl, init) => {
                const url = new URL(String(requestUrl));
                expect(url.origin).toBe(serviceOrigin);
                if (url.pathname === '/accounts/v1/features') {
                    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
                }
                if (url.pathname.endsWith('/health')) return Response.json({});
                expect(url.pathname).toBe('/accounts/v1/auth/mtls/claim');
                const body = JSON.parse(String(init?.body));
                expect(body.purpose).toBe('account_directory');
                expect(body.code === 'browser-return-code').toBe(true);
                const hash = encodeHex(await digest('SHA-256', new TextEncoder().encode(body.proof))).toLowerCase();
                expect(hash === startUrl.searchParams.get('proofHash')).toBe(true);
                return Response.json({ success: true, token: 'directory-browser-fixture' });
            });
            const code = 'browser-return-code';
            await expect(completeAccountDirectoryCertificateReturn({ ...params, code, accountServiceEndpoint: serviceOrigin + '/other' })).rejects.toThrow();
            expect(boundary.request).not.toHaveBeenCalled();
            await expect(completeAccountDirectoryCertificateReturn({ ...params, code })).resolves.toMatchObject({ kind: 'authenticated' });
            expect(Boolean(await TokenStorage.accountDirectoryAuthCredentials.get({ endpoint: serviceEndpoint, serverIdentityId }))).toBe(true);
            expect(await TokenStorage.getCredentialsForServerUrl(target.descriptor.canonicalServerUrl, { serverId: firstHome.id })).toBeNull();
        } finally {
            clearTabActiveServerId();
        }
    });

    it('suppresses automatic entry after deliberate Directory sign-out at the same mounted address', async () => {
        const serverIdentityId = 'srv_directory_cert_signed_out';
        const input = directoryIntent(serverIdentityId);
        const storageTarget = { endpoint: serviceEndpoint, serverIdentityId };
        boundary.approvedCertificateOrigin.current = serviceOrigin;
        expect(await TokenStorage.accountDirectoryAuthCredentials.logout(storageTarget)).toBe(true);
        await expect(beginAccountDirectoryCertificateSignIn({ ...input, automatic: true })).resolves.toMatchObject({ kind: 'cancelled' });
        expect(boundary.request).not.toHaveBeenCalled();
        expect(await TokenStorage.readHomeAutomaticSignInIntent({ endpoint: serviceOrigin + '/other', serverIdentityId })).toBe('eligible');
        expect(await TokenStorage.readHomeAutomaticSignInIntent({ ...storageTarget, serverIdentityId: 'other-identity' })).toBe('eligible');
    });


    async function certificateRouteSchemas() {
        type Schema = { safeParse: (input: unknown) => { success: boolean } };
        type RouteSchema = { body?: Schema; querystring?: Schema };
        const routes = new Map<string, RouteSchema>();
        const capture = (method: string) => (path: string, options: { schema: RouteSchema }) => {
            routes.set(method + ' ' + path, options.schema);
        };
        // Capture the route's actual validators without starting an HTTP listener or a database.
        // Loaded by name: the App's type check can't resolve the server's own '@/' imports.
        const { registerMtlsAuthRoutes } = await vi.importActual<{ registerMtlsAuthRoutes(app: unknown): void }>(
            '../../../../server/sources/app/auth/providers/mtls/registerMtlsAuthRoutes',
        );
        registerMtlsAuthRoutes({ get: capture('GET'), post: capture('POST') });
        return {
            start: routes.get('GET /v1/auth/mtls/start')!.querystring!,
            claim: routes.get('POST /v1/auth/mtls/claim')!.body!,
        };
    }

    it.each([
        { entry: 'direct', outage: undefined, decision: 'saved' },
        { entry: 'browser', outage: undefined, decision: 'later' },
        { entry: 'browser', outage: undefined, decision: 'interrupted' },
        { entry: 'browser', outage: 'before creation', decision: 'interrupted' },
        { entry: 'browser', outage: 'after creation', decision: 'later' },
        { entry: 'browser', outage: 'lost pending custody', decision: 'later' },
        { entry: 'browser', outage: 'local storage', decision: 'later' },
    ] as const)('uses the server enrollment schemas for encrypted Directory sign-up ($entry, failure: $outage, disclosure: $decision)', async ({ entry, outage, decision }) => {
        if (outage === 'local storage') {
            const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
            const { invoke } = createDesktopSecureStorageBoundary();
            Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
            vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string, args?: Readonly<Record<string, unknown>>) => {
                if (command === 'desktop_secure_storage_write'
                    && String(args?.key).includes(ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY)) throw new Error('Storage unavailable');
                return invoke(command, args);
            } });
            const storage = installLocalStorageMock();
            const locks = installWebLockManagerMock();
            onTestFinished(() => {
                locks.restore();
                storage.restore();
                vi.unstubAllGlobals();
                Object.defineProperty(Platform, 'OS', os);
            });
        }
        const serverIdentityId = 'srv_directory_cert_encrypted_' + (outage?.replaceAll(' ', '_') ?? decision);
        const input = directoryIntent(serverIdentityId);
        const schemas = await certificateRouteSchemas();
        const code = 'encrypted-enrollment';
        const accountId = 'new-certificate-account';
        const token = createAccountTokenForTests(accountId);
        const enrollment = createDirectoryEnrollmentFixture(serverIdentityId, accountId, token);
        const gateway = 'https://directory-create-cert.example.test:9443/certificates';
        const service: VerifiedAccountServiceAuthority = {
            ...input.service,
            snapshot: { status: 'ready', features: {
                ...input.service.snapshot.features,
                homeConnectionDescriptor: {
                    v: 1, revision: 1, homeServerIdentityId: serverIdentityId,
                    canonicalServerUrl: serviceEndpoint, endpoints: [{ kind: 'https', url: gateway }],
                },
            } },
        };
        const gatewayListener = 'http://127.0.0.1:49151' + new URL(gateway).pathname;
        const requests: string[] = [];
        const failedReads: string[] = [];
        const advisoryAddress = 'https://other-certificate-service.example.test';
        if (entry === 'direct') {
            const profile = await adoptHomeProfile({
                descriptor: { v: 1, revision: 1, homeServerIdentityId: serverIdentityId,
                    canonicalServerUrl: serviceEndpoint, endpoints: [{ kind: 'https', url: advisoryAddress }] },
                source: 'qr', descriptorAuthority: 'advisory',
            });
            onTestFinished(async () => { await removeServerProfile(profile.id); });
        }
        let createdPublicKey = '';
        if (entry === 'direct') boundary.approvedCertificateOrigin.current = new URL(gateway).origin;
        boundary.request.mockImplementation(async (requestUrl, init) => {
            const url = new URL(String(requestUrl));
            expect(url.origin).not.toBe(advisoryAddress);
            if ((outage === 'before creation' && url.href === gateway + '/v1/features')
                || (outage === 'after creation' && createdPublicKey
                    && (url.href === serviceEndpoint + '/v1/features' || url.href === serviceEndpoint + '/v1/account/encryption'))) {
                failedReads.push(url.href);
                return new Response(null, { status: 503 });
            }
            if ([serviceEndpoint, gateway, gatewayListener].some(base => url.href === base + '/v1/features')) {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
            }
            if (url.pathname.endsWith('/health')) return Response.json({});
            if (url.href === serviceEndpoint + '/v1/account/encryption') {
                const response = await enrollment.request(init);
                if (outage === 'lost pending custody') {
                    await TokenStorage.clearPendingAccountDirectoryAuth({ endpoint: serviceEndpoint, serverIdentityId });
                }
                return response;
            }
            const body = JSON.parse(String(init?.body));
            if (url.href === gatewayListener + '/v1/auth/mtls') {
                expect(new Headers(init?.headers).get(admissionHeader)).toBe('local-certificate-admission');
                expect(MtlsDirectSignInInputV1Schema.safeParse(body).success).toBe(true);
                expect(body.provisionE2ee).toBe(true);
                requests.push('direct start');
                return Response.json({ success: true, pending: code });
            }
            if (url.href === serviceEndpoint + '/v1/auth/challenge') {
                expect(requests).toEqual([entry === 'direct' ? 'direct start' : 'browser claim']);
                expect(KeyChallengeV2IssueRequestSchema.safeParse(body).success).toBe(true);
                expect(body.continuation).toEqual(createMtlsAccountEnrollmentContinuationV1(code));
                requests.push('challenge');
                return Response.json({
                    challengeId: 'directory-challenge', nonce: 'directory-nonce',
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: serviceOrigin, serverIdentityId },
                });
            }
            expect(url.href).toBe(serviceEndpoint + '/v1/auth/mtls/claim');
            expect(schemas.claim.safeParse(body).success).toBe(true);
            expect(body.purpose).toBe('account_directory');
            expect(body.provisionE2ee).toBe(true);
            expect(body.code === code).toBe(true);
            if (!body.challengeId) {
                requests.push('browser claim');
                return Response.json({ success: true, pending: code });
            }
            expect(requests.at(-1)).toBe('challenge');
            expect(body.challengeId).toBe('directory-challenge');
            requests.push('final claim');
            createdPublicKey = body.publicKey;
            enrollment.created(body.publicKey);
            return Response.json({ success: true, token });
        });
        const reminder = { kind: 'account_service' as const, serverIdentityId };
        const shownPublicKeys: string[] = [];
        let pendingAtDisclosure: Promise<boolean> | undefined;
        vi.mocked(Modal.show).mockImplementation(({ component, props, onHostUnmount }) => {
            if (component !== SecretKeyBackupModal) return 'other-modal';
            const { secret, onSaved, onDefer } = props as ComponentProps<typeof SecretKeyBackupModal>;
            if (!(secret instanceof Uint8Array)) throw new Error('Expected the recovery key bytes');
            shownPublicKeys.push(encodeBase64(deriveAccountSigningPublicKey(secret)));
            pendingAtDisclosure = TokenStorage.getRecoveryKeyReminderPending(reminder);
            void pendingAtDisclosure.then(async () => {
                if (decision === 'interrupted') onHostUnmount?.();
                else if (decision === 'saved') await onSaved?.();
                else await onDefer?.();
            });
            return 'recovery-key';
        });
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        onTestFinished(() => { vi.mocked(Modal.show).mockReset(); vi.mocked(Modal.confirm).mockReset(); });
        if (outage === 'before creation') {
            const failure = await beginAccountDirectoryCertificateSignIn({ ...input, service, provisioningMode: 'e2ee' })
                .catch((error: unknown) => error);
            expect(failedReads).toContain(gateway + '/v1/features');
            expect(requests).toEqual([]);
            expect(shownPublicKeys).toEqual([]);
            expect(describeAccountServiceCertificateError(failure).body)
                .toBe(t('settingsAccount.accountServiceOAuth.errors.unavailable.body'));
            return;
        }
        const started = await beginAccountDirectoryCertificateSignIn({ ...input, service, provisioningMode: 'e2ee' });
        if (entry === 'browser') {
            if (started.kind !== 'browser') throw new Error('Expected browser handoff');
            const browserStart = new URL(started.url);
            expect(browserStart.origin + browserStart.pathname).toBe(gateway + '/v1/auth/mtls/start');
            const startQuery = Object.fromEntries(browserStart.searchParams);
            expect(schemas.start.safeParse(startQuery).success).toBe(true);
            expect(startQuery).not.toHaveProperty('credentialKind');
            expect(startQuery.purpose).toBe('account_directory');
            const callback = Object.fromEntries(new URL(startQuery.returnTo).searchParams);
            const retry = vi.fn(async () => {});
            const result = await completeAccountDirectoryCertificateReturn({ ...callback, code }, undefined, retry);
            if (outage === 'after creation' || outage === 'lost pending custody') {
                if (outage === 'after creation') expect(failedReads).not.toHaveLength(0);
                expect(result).toMatchObject({
                    kind: 'failed', code: 'certificate-account-created', retryable: false, accountCredentialCommitted: false,
                });
                if (result.kind !== 'failed') throw new Error('Expected the committed creation to fail local sign-in');
                expect(describeAccountServiceCertificateOutcomeFailure(result)).toEqual({
                    title: t('welcome.signInWithCertificate'), body: t('settingsAccount.certificateAccountCreated'), anotherWay: true,
                });
                expect(retry).not.toHaveBeenCalled();
            } else if (outage === 'local storage') {
                expect(result).toMatchObject({
                    kind: 'failed', code: 'credential-storage-failed', retryable: false, accountCredentialCommitted: false,
                });
                if (result.kind !== 'failed') throw new Error('Expected local storage to fail after creation');
                expect(describeAccountServiceCertificateOutcomeFailure(result).body)
                    .toBe(t('settingsAccount.accountServiceOAuth.errors.storage.body'));
                expect(retry).not.toHaveBeenCalled();
            } else {
                expect(result).toMatchObject({ kind: 'authenticated' });
            }
        } else {
            expect(started.kind).toBe('authenticated');
            expect(boundary.startEndpoint).toHaveBeenCalledWith(new URL(gateway).origin, 'approved');
        }
        expect(requests).toEqual([entry === 'direct' ? 'direct start' : 'browser claim', 'challenge', 'final claim']);
        expect(shownPublicKeys).toEqual([createdPublicKey]);
        expect(await pendingAtDisclosure, 'reminder persisted before the dialog opened').toBe(true);
        expect(await TokenStorage.getRecoveryKeyReminderPending(reminder)).toBe(decision !== 'saved');
        const discardPrompts = vi.mocked(Modal.confirm).mock.calls.filter(
            ([title]) => title === t('settingsAccount.firstKeyRecovery.abandonConfirmTitle'),
        );
        expect(discardPrompts).toHaveLength(decision === 'later' ? 1 : 0);
        if (decision === 'interrupted') {
            const { TokenStorage: reloadedStorage } = await vi.importActual<typeof import('@/auth/storage/tokenStorage')>(
                '@/auth/storage/tokenStorage?reload',
            );
            expect(reloadedStorage === TokenStorage).toBe(false);
            expect(await reloadedStorage.getRecoveryKeyReminderPending(reminder)).toBe(true);
        }
        if (outage === 'after creation' || outage === 'lost pending custody') {
            const target = { endpoint: serviceEndpoint, serverIdentityId };
            expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toBeNull();
            expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
            return;
        }
        expect(enrollment.read()).toMatchObject({ binding: { mlDsa65Pk: expect.any(String), xWingDraft11Pk: expect.any(String) } });
        const target = { endpoint: serviceEndpoint, serverIdentityId };
        if (outage === 'local storage') {
            expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toBeNull();
            expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
        } else {
            expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toMatchObject({ token });
        }
    });

    it.each(['direct', 'browser'] as const)('uses explicit Cloud terms acceptance for plain Directory sign-up by %s', async entry => {
        const serverIdentityId = 'srv_directory_cert_cloud_' + entry;
        const input = directoryIntent(serverIdentityId);
        const { claim } = await certificateRouteSchemas();
        let signupRequests = 0;
        if (entry === 'direct') boundary.approvedCertificateOrigin.current = serviceOrigin;
        boundary.request.mockImplementation(async (requestUrl, init) => {
            const url = new URL(String(requestUrl));
            if (url.pathname.endsWith('/v1/features')) {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
            }
            if (url.pathname.endsWith('/health')) return Response.json({});
            const body = JSON.parse(String(init?.body));
            expect((entry === 'direct' ? MtlsDirectSignInInputV1Schema : claim).safeParse(body).success).toBe(true);
            expect(body.termsAcceptance).toEqual({ version: HAPPIER_CLOUD_TERMS_VERSION });
            signupRequests++;
            return Response.json({ success: true, token: 'directory-plain-fixture' });
        });
        const controller = new AbortController();
        const start = () => beginAccountDirectoryCertificateSignIn({
            ...input, service: { ...input.service, canonicalServerUrl: HAPPIER_CLOUD_ORIGIN },
            provisioningMode: 'plain', signal: controller.signal,
        });
        const screen = await renderScreen(createElement(ModalProvider));
        const complete = entry === 'direct' ? start : async () => {
            const browser = await start();
            if (browser.kind !== 'browser') throw new Error('Expected browser handoff');
            const query = new URL(browser.url).searchParams;
            const callback = Object.fromEntries(new URL(query.get('returnTo')!).searchParams);
            return completeAccountDirectoryCertificateReturn({ ...callback, code: 'plain-enrollment' }, controller.signal);
        };
        try {
            let result!: ReturnType<typeof complete>;
            await act(async () => {
                result = complete();
                void result.catch(() => {});
            });
            await Promise.race([
                result.then(() => { throw new Error('Cloud sign-up completed without asking for consent'); }),
                vi.waitFor(() => expect(screen.findByTestId('hosted-terms-accept')).toBeTruthy()),
            ]);
            expect(signupRequests).toBe(0);
            await screen.pressByTestIdAsync('hosted-terms-accept');
            await screen.pressByTestIdAsync('hosted-terms-continue');
            await expect(result).resolves.toMatchObject({ kind: 'authenticated' });
            expect(signupRequests).toBe(1);
        } finally {
            controller.abort();
            await screen.unmount();
        }
    });

    it('replaces an abandoned certificate browser return when approved automatic direct sign-in is available', async () => {
        const serverIdentityId = 'srv_abandoned_directory_certificate';
        const input = directoryIntent(serverIdentityId);
        const started = await beginAccountDirectoryCertificateSignIn(input);
        if (started.kind !== 'browser') throw new Error('Expected browser handoff');
        const query = new URL(started.url).searchParams;
        const callback = Object.fromEntries(new URL(query.get('returnTo')!).searchParams);
        boundary.approvedCertificateOrigin.current = serviceOrigin;
        boundary.request.mockImplementation(async (requestUrl) => {
            const url = new URL(String(requestUrl));
            if (url.pathname.endsWith('/v1/features')) {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
            }
            if (url.pathname.endsWith('/health')) return Response.json({});
            expect(url.pathname).toBe('/accounts/v1/auth/mtls');
            return Response.json({ success: true, token: 'directory-after-browser-fixture' });
        });
        await expect(beginAccountDirectoryCertificateSignIn({ ...input, automatic: true }))
            .resolves.toMatchObject({ kind: 'authenticated' });
        await expect(completeAccountDirectoryCertificateReturn({ ...callback, code: 'retired-return' }))
            .rejects.toMatchObject({ code: 'invalid-code' });
    });

    it.each([
        ['keyed', 'welcome.chooseEncryptionEncrypted'],
        ['keyless', 'welcome.certificateCreatePlain'],
    ] as const)('names the encryption choice before creating a %s Directory Account', async (mode, choice) => {
        const input = directoryIntent('srv_directory_certificate_confirm');
        vi.mocked(Modal.confirm).mockClear();
        await expect(launchAccountServiceCertificateAuthentication({
            authority: input.service, intent: input.intent, returnTo: input.returnTo,
            execution: { kind: 'mtls', action: 'provision', mode },
            authenticationActions: [{
                method: { id: 'mtls', enabledActions: [{ id: 'provision', mode }] }, action: { id: 'provision', mode },
                execution: { kind: 'mtls', action: 'provision', mode },
            }],
        })).resolves.toEqual({ kind: 'cancelled' });
        expect(Modal.confirm).toHaveBeenCalledWith(
            t('welcome.createAccount'), t(choice), expect.any(Object),
        );
        expect(boundary.request).not.toHaveBeenCalled();
    });

    it.each(['keyed-authentication-required', 'signup-provider-disabled'] as const)(
        'preserves and presents the server Directory refusal %s', async code => {
            const serverIdentityId = 'srv_directory_cert_refusal';
            boundary.approvedCertificateOrigin.current = serviceOrigin;
            boundary.request.mockImplementation(async (requestUrl) => {
                const url = new URL(String(requestUrl));
                if (url.pathname.endsWith('/v1/features')) {
                    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
                }
                if (url.pathname.endsWith('/health')) return Response.json({});
                return Response.json({ error: code }, { status: 403 });
            });
            const refusal = await beginAccountDirectoryCertificateSignIn(directoryIntent(serverIdentityId)).catch(error => error);
            expect(refusal).toMatchObject({ code, status: 403 });
            expect(describeAccountServiceCertificateError(refusal).body)
                .toBe(t(code === 'signup-provider-disabled' ? 'errors.signupDisabled' : 'welcome.certificateNoAccountBody'));
        },
    );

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
                    canonicalServerUrl: own + suffix,
                    endpoints: [{ kind: 'https', url: own }, { kind: 'https', url: kept }] },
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

    const certificateEntry = (...creates: readonly ('keyed' | 'keyless' | 'either')[]) => Response.json({
        v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
        actions: [['login', 'keyless'], ...creates.map(mode => ['provision', mode])].map(([action, mode]) => ({
            kind: 'authenticate', methodId: 'mtls', action, mode, origin: 'home', presentation: { displayName: 'Certificate' },
        })),
    });

    it.each(['welcome.chooseEncryptionPlain', 'welcome.chooseEncryptionEncrypted', 'common.cancel', 'unreadable'] as const)(
        'lets a new person choose the protection their Home allows (%s)', async choice => {
            boundary.approvedCertificateOrigin.current = 'https://edge.example.test';
            const signIns: Record<string, unknown>[] = [];
            boundary.request.mockImplementation(async (input, init) => {
                const path = new URL(String(input)).pathname;
                if (path === '/v1/features') {
                    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home_team' } } });
                }
                if (path === '/health') return Response.json({});
                if (path === '/v1/auth/entry') {
                    return choice === 'unreadable' ? new Response(null, { status: 503 }) : certificateEntry('keyed', 'keyless');
                }
                expect(path).toBe('/v1/auth/mtls');
                const body = JSON.parse(String(init?.body));
                signIns.push(body);
                if (body.provisionPlain === true) return Response.json({ success: true, token: 'new-account' });
                // The encrypted creation has its own start; another person's Account behind it still asks for its key.
                return body.purpose === 'mtls_account_enrollment'
                    ? Response.json({ error: 'restore-required' }, { status: 409 })
                    : Response.json({ error: 'keyed-authentication-required' }, { status: 403 });
            });
            vi.mocked(Modal.confirm).mockClear();
            const choose = vi.mocked(Modal.alertAsync).mockReset().mockImplementation(async (_title, _body, buttons) => {
                buttons?.find(({ text }) => text === t(choice === 'unreadable' ? 'common.cancel' : choice))?.onPress?.();
            });
            onTestFinished(() => { choose.mockReset(); });
            const loginWithCredentials = vi.fn(async () => ({ kind: 'completed' as const }));
            const outcome = await executeHomeAuthentication({ request, loginWithCredentials, returnTo: '/' });

            if (choice === 'unreadable') {
                expect(choose).not.toHaveBeenCalled();
                expect(outcome).toMatchObject({ kind: 'certificate_failed', reason: 'request_failed' });
            } else {
                expect(choose).toHaveBeenCalledOnce();
                expect(choose.mock.calls[0]?.[0]).toBe(t('welcome.certificateNoAccountTitle'));
                expect(choose.mock.calls[0]?.[2]?.map(({ text }) => text)).toEqual([
                    t('welcome.chooseEncryptionEncrypted'), t('welcome.chooseEncryptionPlain'), t('common.cancel'),
                ]);
            }
            expect(Modal.confirm).not.toHaveBeenCalled();
            expect(signIns).toEqual([{},
                ...(choice === 'welcome.chooseEncryptionPlain' ? [{ provisionPlain: true }] : []),
                ...(choice === 'welcome.chooseEncryptionEncrypted'
                    ? [{ purpose: 'mtls_account_enrollment', proofHash: expect.stringMatching(/^[a-f0-9]{64}$/) }] : []),
            ]);
            if (choice === 'welcome.chooseEncryptionEncrypted') expect(outcome).toEqual({ kind: 'certificate_failed', reason: 'restore_required' });
            expect(loginWithCredentials).toHaveBeenCalledTimes(choice === 'welcome.chooseEncryptionPlain' ? 1 : 0);
        },
    );

    it('creates the encrypted Account with the certificate this sign-in just tried', async () => {
        const gateway = 'https://edge.example.test';
        boundary.approvedCertificateOrigin.current = gateway;
        boundary.trial.enabled = true;
        const presented: Array<[string, string]> = [];
        boundary.request.mockImplementation(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/features') {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home_team' } } });
            }
            if (path === '/health') return Response.json({});
            if (path === '/v1/auth/entry') return certificateEntry('keyed', 'keyless');
            const { purpose = 'sign_in' } = JSON.parse(String(init?.body));
            presented.push([purpose, new Headers(init?.headers).get(admissionHeader) ?? '']);
            return purpose === 'sign_in'
                ? Response.json({ error: 'keyed-authentication-required' }, { status: 403 })
                : Response.json({ error: 'not-eligible' }, { status: 403 });
        });
        const choose = vi.mocked(Modal.alertAsync).mockReset().mockImplementation(async (_title, _body, buttons) => {
            buttons?.find(({ text }) => text === t('welcome.chooseEncryptionEncrypted'))?.onPress?.();
        });
        onTestFinished(() => { choose.mockReset(); });
        const screen = await renderScreen(createElement(ModalProvider));
        let ongoing!: ReturnType<typeof executeHomeAuthentication>;
        await act(async () => {
            ongoing = executeHomeAuthentication({ request, loginWithCredentials: vi.fn(), returnTo: '/', chooseAnotherCertificate: true });
        });
        await vi.waitFor(() => expect(screen.findHostByTestId('home-address-decision.choose-certificate')).not.toBeNull());
        await screen.pressByTestIdAsync('home-address-decision.choose-certificate');
        await ongoing;
        expect(presented).toEqual([['sign_in', 'staged'], ['mtls_account_enrollment', 'staged']]);
        // Nothing was created, so the certificate saved on this device stays the one it had.
        expect(boundary.trial.saved).toBe('original');
        await screen.unmount();
    });

    it.each([
        { decision: 'accepted', invitation: false },
        { decision: 'declined', invitation: false },
        { decision: 'automatic', invitation: false },
        { decision: 'managed refusal', invitation: false },
        { decision: 'accepted', invitation: true },
        { decision: 'declined', invitation: true },
    ] as const)(
        'handles a first certificate sign-in ($decision, invitation: $invitation)', async ({ decision, invitation }) => {
            const gateway = 'https://edge.example.test';
            boundary.approvedCertificateOrigin.current = gateway;
            const confirm = vi.mocked(Modal.confirm);
            confirm.mockClear();
            if (decision === 'accepted' || decision === 'declined') confirm.mockResolvedValueOnce(decision === 'accepted');
            const teamAdmission = invitation ? { teamId: 'team-1', invitationToken: 'invitation', origin: 'home' as const } : undefined;
            const firstRequest = invitation ? { teamId: 'team-1', admission: { kind: 'team_invitation', token: 'invitation' } } : {};
            const signIns: unknown[] = [];
            boundary.request.mockImplementation(async (input, init) => {
                const path = new URL(String(input)).pathname;
                if (path === '/v1/features') {
                    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home_team' } } });
                }
                if (path === '/health') return Response.json({});
                if (path === '/v1/auth/entry') return certificateEntry('keyless');
                expect(path).toBe('/v1/auth/mtls');
                const body = JSON.parse(String(init?.body));
                signIns.push(body);
                return body.provisionPlain === true
                    ? Response.json({ success: true, token: 'new-account', ...(invitation ? { teamId: 'team-1' } : {}) })
                    : Response.json({
                        error: decision === 'managed refusal' ? 'not-eligible' : 'keyed-authentication-required',
                        ...(invitation ? { teamInvitation: true } : {}),
                    }, { status: 403 });
            });
            const loginWithCredentials = vi.fn(async () => ({ kind: 'completed' as const }));
            const outcome = await executeHomeAuthentication({
                request, loginWithCredentials, returnTo: '/', automatic: decision === 'automatic' ? true : undefined, teamAdmission,
            });
            expect(confirm).toHaveBeenCalledTimes(decision === 'accepted' || decision === 'declined' ? 1 : 0);
            expect(signIns).toEqual(decision === 'accepted' ? [firstRequest, { ...firstRequest, provisionPlain: true }] : [firstRequest]);
            if (invitation) {
                expect(confirm).toHaveBeenCalledWith(
                    t('teams.join.joinThisTeamTitle'),
                    expect.stringContaining(t('teams.join.createCertificateAccountAndJoin')),
                    expect.objectContaining({ confirmText: t('teams.join.createAccountAndJoin') }),
                );
                expect(confirm.mock.calls[0]?.[1]).toContain(t('welcome.certificateCreatePlain'));
            }
            if (decision === 'accepted') expect(loginWithCredentials).toHaveBeenCalledWith(
                { token: 'new-account' }, expect.objectContaining({ signInMethodId: 'mtls' }),
            );
            else expect(loginWithCredentials).not.toHaveBeenCalled();
            if (decision === 'automatic') expect(outcome).toEqual({ kind: 'certificate_failed', reason: 'consent_required' });
            if (decision === 'managed refusal') expect(outcome).toMatchObject({ reason: 'account_not_eligible' });
        },
    );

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

    it.each(['the saved Home is forgotten', 'Welcome closes at chooser handoff'] as const)(
        'releases the certificate choice before sign-in when %s', async decision => {
            const gateway = 'https://edge.example.test';
            boundary.approvedCertificateOrigin.current = gateway;
            boundary.trial.enabled = true;
            const home = await adoptHomeProfile({ descriptor: target.descriptor, source: 'url' });
            const saved = { kind: 'saved_profile' as const, profileRef: home.id };
            const controller = new AbortController();
            const loginWithCredentials = vi.fn();
            const screen = await renderScreen(createElement(ModalProvider));
            const hide = vi.mocked(Modal.hide);
            const hideModal = hide.getMockImplementation()!;
            const forgotten = decision === 'the saved Home is forgotten';
            let ongoing!: ReturnType<typeof executeHomeAuthentication>;
            await act(async () => {
                ongoing = executeHomeAuthentication({
                    request: { ...request, authority: { purpose: 'home', target: saved }, intendedHome: saved },
                    loginWithCredentials,
                    returnTo: '/',
                    signal: controller.signal,
                    chooseAnotherCertificate: true,
                });
            });
            try {
                await vi.waitFor(() => expect(screen.findHostByTestId('home-address-decision.choose-certificate')).not.toBeNull());
                if (forgotten) {
                    await removeServerProfile(home.id);
                } else {
                    hide.mockImplementationOnce(id => {
                        controller.abort();
                        hideModal(id);
                    });
                }
                await screen.pressByTestIdAsync('home-address-decision.choose-certificate');

                expect(await ongoing).toEqual(forgotten
                    ? { kind: 'certificate_failed', reason: 'destination_unavailable' }
                    : { kind: 'handled' });
                expect(boundary.trial.chosen).not.toBe('');
                expect(boundary.request).not.toHaveBeenCalled();
                expect(loginWithCredentials).not.toHaveBeenCalled();
                expect(boundary.trial.saved).toBe('original');
                expect(boundary.trial.cancelled).toEqual([boundary.trial.chosen]);
            } finally {
                controller.abort();
                await ongoing;
                await screen.unmount();
                if (!forgotten) await removeServerProfile(home.id);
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

    it.each([
        { decision: 'asked', topology: 'mixed' },
        { decision: 'unattended', topology: 'mixed' },
        { decision: 'unattended', topology: 'https-only' },
    ] as const)('uses the $topology Home gateway only when asked ($decision)', async ({ decision, topology }) => {
        const serverIdentityId = 'srv_mixed_certificate_gateway';
        const gateway = 'https://named-gateway.example.test:8443/happier';
        const kept = 'https://kept-gateway.example.test:9443/other';
        const localEndpoint = 'http://127.0.0.1:49151/happier';
        boundary.approvedCertificateOrigin.current = new URL(gateway).origin;
        boundary.otherCertificate.set(new URL(kept).origin, 'other');
        const confirm = vi.mocked(Modal.confirm);
        confirm.mockClear();
        if (decision === 'asked') confirm.mockImplementationOnce(async (_title, message) => {
            expect(message).toContain(gateway);
            expect(boundary.startEndpoint).not.toHaveBeenCalled();
            expect(boundary.request).not.toHaveBeenCalled();
            return true;
        });
        boundary.request.mockImplementation(async (input) => {
            const url = String(input);
            expect(url.startsWith(localEndpoint + '/')).toBe(true);
            if (url.endsWith('/v1/features')) {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
            }
            if (url.endsWith('/health')) return Response.json({});
            expect(url.endsWith('/v1/auth/mtls')).toBe(true);
            return Response.json({ error: 'restore-required' }, { status: 409 });
        });
        const home = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: serverIdentityId, revision: 1, canonicalServerUrl: gateway,
                endpoints: [{ kind: 'https', url: gateway },
                    ...(topology === 'mixed' ? [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) }] : []),
                ] },
            source: 'url',
            descriptorAuthority: 'current_connection_observation',
            addressSelection: { serverIdentityId, enteredUrl: kept, canonicalServerUrl: gateway, useCanonical: false },
        });
        const saved = { kind: 'saved_profile' as const, profileRef: home.id };
        try {
            const outcome = await executeHomeAuthentication({
                request: { ...request, authority: { purpose: 'home', target: saved }, intendedHome: saved },
                loginWithCredentials: vi.fn(),
                returnTo: '/',
                ...(decision === 'asked' ? { confirmCertificateGateway: true } : { automatic: true }),
            });
            if (decision === 'asked') {
                expect.soft(confirm).toHaveBeenCalledOnce();
                expect.soft(boundary.startEndpoint).toHaveBeenCalledWith(new URL(gateway).origin, 'approved');
                expect(outcome).toEqual({ kind: 'certificate_failed', reason: 'restore_required' });
            } else {
                expect(confirm).not.toHaveBeenCalled();
                expect.soft(boundary.startEndpoint).not.toHaveBeenCalled();
                expect.soft(boundary.request).not.toHaveBeenCalled();
                expect(outcome).toEqual({ kind: 'certificate_failed', reason: 'no_https_address', gatewayUrl: gateway });
            }
        } finally {
            confirm.mockClear();
            await removeServerProfile(home.id);
        }
    });

    it.each([
        { label: 'a current member', route: 'iroh' },
        { label: 'an invitation', route: 'iroh', invitation: true },
        { label: 'an address kept with Iroh advertised first', route: 'kept', irohFirst: true },
        { label: 'an address kept with HTTPS advertised first', route: 'kept' },
        { label: 'a Home using fixed HTTPS', route: 'https' },
        { label: 'a listener answering for another Home', route: 'iroh', mismatch: true },
    ] as const)('prepares browser certificate proof over the Home route for $label', async (scenario) => {
        const gateway = 'https://native-team-gateway.example.test:8443/happier';
        const kept = 'https://native-team-kept.example.test:9443/other';
        const loopback = 'http://127.0.0.1:49162';
        const serverIdentityId = 'srv_native_team_browser';
        const endpointId = 'a'.repeat(64);
        const httpsEndpoint = { kind: 'https', url: gateway } as const;
        const irohEndpoint = { kind: 'iroh', endpointId } as const;
        const endpoints = scenario.route === 'https' ? [httpsEndpoint]
            : 'irohFirst' in scenario ? [irohEndpoint, httpsEndpoint] : [httpsEndpoint, irohEndpoint];
        const profile = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: serverIdentityId, revision: 1, canonicalServerUrl: gateway, endpoints },
            source: 'url',
            descriptorAuthority: 'current_connection_observation',
            ...(scenario.route === 'kept' ? { addressSelection: {
                serverIdentityId, enteredUrl: kept, canonicalServerUrl: gateway, useCanonical: false,
            } } : {}),
        });
        const saved = { kind: 'saved_profile' as const, profileRef: profile.id };
        const target = { serverId: profile.id, serverUrl: gateway };
        const invitation = 'invitation' in scenario;
        const memberToken = createAccountTokenForTests('native-team-member');
        if (!invitation) expect(await TokenStorage.setCredentialsForServerUrl(gateway, target, { token: memberToken })).toBe(true);
        const action = invitation ? request.action : { id: 'connect', mode: 'keyed' } as const;
        const ordinary = scenario.route === 'iroh' ? loopback : scenario.route === 'kept' ? kept : gateway;
        const authorization = (init?: RequestInit) => new Headers(init?.headers).get('authorization');
        const prepareRequests: Array<{ url: string; memberBearer: boolean; hasInvitation: boolean }> = [];
        const ensureHomeTunnel = vi.fn(async () => ({
            leaseId: 'native-team-browser-lease', homeServerIdentityId: serverIdentityId, homeEndpointId: endpointId,
            runtimeOrigin: loopback, carrier: 'iroh' as const, observedPath: 'direct' as const, startedAtMs: 1,
        }));
        getIrohHomeTunnelRuntime({ native: { ensureHomeTunnel, releaseHomeTunnel: async () => {} } });
        boundary.request.mockImplementation(async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/auth/mtls/start')) {
                const body = JSON.parse(String(init?.body));
                prepareRequests.push({ url, memberBearer: authorization(init) === 'Bearer ' + memberToken,
                    hasInvitation: body.admission?.kind === 'team_invitation' });
                if (url !== ordinary + '/v1/auth/mtls/start') return new Response(null, { status: 400 });
                return Response.json(invitation
                    ? { startUrl: '/v1/auth/mtls/start?admissionReference=team-admission', admissionReference: 'team-admission' }
                    : { startUrl: '/v1/auth/mtls/start?purpose=account_identity_connect&handoffReference=member-handoff' });
            }
            if (url === gateway + '/v1/features' && scenario.route !== 'https') throw new TypeError('Network request failed');
            if (url === ordinary + '/v1/features') return Response.json({
                features: {}, capabilities: { serverIdentity: {
                    serverIdentityId: 'mismatch' in scenario ? 'srv_other_home' : serverIdentityId,
                }, server: { canonicalServerUrl: gateway } },
            });
            if (url === ordinary + '/health' || url === ordinary + '/v1/auth/ping') return Response.json({});
            return new Response(null, { status: 404 });
        });
        if (scenario.route === 'kept') vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        try {
            const outcome = await executeHomeAuthentication({
                request: { ...request, method: { id: 'mtls', enabledActions: [action] }, action,
                    authority: { purpose: 'home', target: saved }, intendedHome: saved },
                loginWithCredentials: vi.fn(),
                returnTo: '/teams/team-1/sign-in',
                confirmCertificateGateway: true,
                teamAdmission: { teamId: 'team-1', ...(invitation ? { invitationToken: 'team-invitation' } : { accountSelection: 'current' }) },
            });
            if ('mismatch' in scenario) {
                expect(outcome).toMatchObject({ kind: 'certificate_failed' });
                expect(prepareRequests).toEqual([]);
                expect(boundary.request.mock.calls.every(([, init]) => !authorization(init))).toBe(true);
                expect(boundary.openUrl).not.toHaveBeenCalled();
                expect(ensureHomeTunnel).toHaveBeenCalledOnce();
                return;
            }
            expect(prepareRequests).toEqual([{
                url: ordinary + '/v1/auth/mtls/start', memberBearer: !invitation, hasInvitation: invitation,
            }]);
            expect(outcome).toEqual({ kind: 'handled' });
            expect(ensureHomeTunnel).toHaveBeenCalledTimes(scenario.route === 'iroh' ? 1 : 0);
            expect(boundary.openUrl).toHaveBeenCalledOnce();
            const start = new URL(boundary.openUrl.mock.calls[0]![0]);
            expect(start.origin + start.pathname).toBe(gateway + '/v1/auth/mtls/start');
            expect((await TokenStorage.readPendingExternalAuthStateForServerUrl(gateway, target)).value?.teamContinuation)
                .toMatchObject({ teamId: 'team-1', homeServerIdentityId: serverIdentityId,
                    purpose: invitation ? 'team_admission' : 'account_identity_connect' });
        } finally {
            await TokenStorage.clearPendingExternalAuth(target);
            await TokenStorage.removeCredentialsForServerUrl(gateway, target);
            await disposeIrohHomeTunnelRuntime();
            await removeServerProfile(profile.id);
        }
    });

    it('reviews the Team certificate at the named gateway and claims it through the kept address', async () => {
        const serverIdentityId = 'srv_team_connect_with_kept_address';
        const gateway = 'https://team-connect-certificate.example.test:8443/happier';
        const kept = 'https://team-connect-kept.example.test:9443/other';
        const home = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: serverIdentityId, revision: 1, canonicalServerUrl: gateway,
                endpoints: [{ kind: 'https', url: gateway }, { kind: 'iroh', endpointId: 'b'.repeat(64) }] },
            source: 'url',
            descriptorAuthority: 'current_connection_observation',
            addressSelection: { serverIdentityId, enteredUrl: kept, canonicalServerUrl: gateway, useCanonical: false },
        });
        const saved = { kind: 'saved_profile' as const, profileRef: home.id };
        const credentialTarget = { serverUrl: gateway, serverId: home.id };
        const account = encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'account-recovered' })), 'base64url');
        const credentials = { token: `header.${account}.original`, secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        const replacement = { ...credentials, token: `header.${account}.replacement` };
        expect(await TokenStorage.setCredentialsForServerUrl(gateway, { serverId: home.id }, credentials)).toBe(true);
        const action = { id: 'connect', mode: 'keyed' } as const;
        boundary.approvedCertificateOrigin.current = new URL(gateway).origin;
        boundary.request.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname.endsWith('/v1/features')) {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
            }
            if (url.pathname.endsWith('/health') || url.pathname.endsWith('/v1/auth/ping')) return Response.json({});
            const headers = new Headers(init?.headers);
            expect(headers.get('Authorization')).toBe(`Bearer ${credentials.token}`);
            if (url.pathname.endsWith('/v1/auth/mtls')) {
                expect(url.href).toBe('http://127.0.0.1:49151/happier/v1/auth/mtls');
                expect(headers.get(admissionHeader)).toBe('local-certificate-admission');
                expect(JSON.parse(String(init?.body))).toEqual({
                    purpose: 'account_identity_connect', teamId: 'team-one', proofHash: expect.stringMatching(/^[0-9a-f]{64}$/),
                });
                return Response.json({ success: true, pending: 'reviewed-code', intent: 'connect', identity: { displayName: 'Maya' } });
            }
            expect(url.href).toBe(kept + '/v1/auth/mtls/claim');
            expect(headers.get(admissionHeader)).toBeNull();
            expect(JSON.parse(String(init?.body))).toEqual({
                purpose: 'account_identity_connect', code: 'reviewed-code', proof: expect.any(String),
            });
            return Response.json({ success: true, token: replacement.token, teamId: 'team-one' });
        });
        vi.mocked(Modal.confirm).mockImplementationOnce(async (_title, message) => {
            expect(message).toContain(gateway);
            expect(boundary.startEndpoint).not.toHaveBeenCalled();
            expect(boundary.request).not.toHaveBeenCalled();
            return true;
        });
        vi.mocked(Modal.show).mockImplementationOnce(modal => {
            expect(modal.props?.review).toEqual({ kind: 'account_certificate_identity', intent: 'connect', displayName: 'Maya' });
            expect(boundary.request.mock.calls.some(([url]) => String(url).endsWith('/v1/auth/mtls/claim'))).toBe(false);
            const answer = modal.props?.onAnswer;
            if (typeof answer !== 'function') throw new Error('Expected certificate connection review');
            answer(true);
            return 'team-certificate-review';
        });
        const loginWithCredentials = vi.fn(async () => ({ kind: 'completed' as const }));
        const onAuthenticated = vi.fn();
        try {
            await expect(executeHomeAuthentication({
                request: { ...request, method: { id: 'mtls', enabledActions: [action] }, action,
                    authority: { purpose: 'home', target: saved }, intendedHome: saved },
                loginWithCredentials,
                returnTo: '/teams/team-one/sign-in?target=' + home.id,
                confirmCertificateGateway: true,
                teamAdmission: { teamId: 'team-one', accountSelection: 'current' },
                onAuthenticated,
            })).resolves.toEqual({ kind: 'handled' });
            expect(Modal.show).toHaveBeenCalled();
            expect(loginWithCredentials).toHaveBeenCalledWith(replacement, { target: credentialTarget, expectedCredentials: credentials });
            expect(onAuthenticated).toHaveBeenCalledWith({ homeServerIdentityId: serverIdentityId, credentials: replacement, teamId: 'team-one' });
        } finally {
            await removeServerProfile(home.id);
        }
    });

    it('does not open the approved gateway in the browser when it names another Home', async () => {
        const serverIdentityId = 'srv_browser_mixed_gateway';
        const gateway = 'https://mixed-browser-gateway.example.test:8443/happier';
        const kept = 'https://kept-browser-address.example.test:9443/other';
        const home = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: serverIdentityId, revision: 1, canonicalServerUrl: gateway,
                endpoints: [{ kind: 'https', url: gateway }, { kind: 'iroh', endpointId: 'a'.repeat(64) }] },
            source: 'url',
            descriptorAuthority: 'current_connection_observation',
            addressSelection: { serverIdentityId, enteredUrl: kept, canonicalServerUrl: gateway, useCanonical: false },
        });
        const saved = { kind: 'saved_profile' as const, profileRef: home.id };
        const originalOs = Platform.OS;
        Platform.OS = 'web';
        const location = { origin: 'https://app.example.test', assign: vi.fn() };
        vi.stubGlobal('location', location);
        vi.stubGlobal('window', { location });
        const storage = installLocalStorageMock();
        const locks = installWebLockManagerMock();
        const confirm = vi.mocked(Modal.confirm);
        confirm.mockImplementationOnce(async (_title, message) => {
            expect(message).toContain(gateway);
            return true;
        });
        boundary.request.mockImplementation(async () => Response.json({
            features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_other_home' } },
        }));
        try {
            await expect(executeHomeAuthentication({
                request: { ...request, authority: { purpose: 'home', target: saved }, intendedHome: saved },
                loginWithCredentials: vi.fn(),
                returnTo: '/',
                confirmCertificateGateway: true,
            })).resolves.toEqual({ kind: 'certificate_failed', reason: 'destination_unavailable' });
            expect(boundary.request).toHaveBeenCalledOnce();
            expect(boundary.request.mock.calls[0]?.[0]).toBe(gateway + '/v1/features');
            expect(location.assign).not.toHaveBeenCalled();
        } finally {
            Platform.OS = originalOs;
            vi.unstubAllGlobals();
            storage.restore();
            locks.restore();
            await removeServerProfile(home.id);
        }
    });

    it.each(['continue', 'cancel', 'request aborted', 'Home changed'] as const)('hands a gateway the App cannot read to the browser after %s', async decision => {
        const suffix = decision.toLowerCase().replace(' ', '-');
        const serverIdentityId = `srv_browser_mixed_${suffix}`;
        const gateway = `https://${suffix}.mixed-browser-gateway.example.test:8443/happier`;
        const kept = 'https://kept-browser-address.example.test:9443/other';
        const home = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: serverIdentityId, revision: 1, canonicalServerUrl: gateway,
                endpoints: [{ kind: 'https', url: gateway }, { kind: 'iroh', endpointId: 'a'.repeat(64) }] },
            source: 'url',
            descriptorAuthority: 'current_connection_observation',
            addressSelection: { serverIdentityId, enteredUrl: kept, canonicalServerUrl: gateway, useCanonical: false },
        });
        const saved = { kind: 'saved_profile' as const, profileRef: home.id };
        const originalOs = Platform.OS;
        Platform.OS = 'web';
        const location = { origin: 'https://app.example.test', assign: vi.fn() };
        vi.stubGlobal('location', location);
        vi.stubGlobal('window', { location });
        const storage = installLocalStorageMock();
        const locks = installWebLockManagerMock();
        const confirmation = vi.mocked(Modal.confirm);
        const confirmGateway = () => confirmation.mockImplementationOnce(async (_title, message) => {
            expect(message).toContain(gateway);
            return decision !== 'cancel';
        });
        confirmGateway();
        const abort = new AbortController();
        const loginWithCredentials = vi.fn();
        boundary.request.mockImplementation(async () => {
            if (decision === 'Home changed') await removeServerProfile(home.id);
            if (decision === 'request aborted') abort.abort();
            throw new TypeError('Failed to fetch');
        });
        const signIn = () => executeHomeAuthentication({
            request: { ...request, authority: { purpose: 'home', target: saved }, intendedHome: saved },
            loginWithCredentials,
            returnTo: '/',
            confirmCertificateGateway: true,
            signal: abort.signal,
        });
        try {
            expect(await signIn()).toEqual(decision === 'Home changed'
                ? { kind: 'certificate_failed', reason: 'destination_unavailable' }
                : { kind: 'handled' });
            if (decision === 'cancel') expect(boundary.request).not.toHaveBeenCalled();
            else expect(boundary.request.mock.calls.map(([url]) => url)).toEqual([gateway + '/v1/features']);
            expect(location.assign).toHaveBeenCalledTimes(decision === 'continue' ? 1 : 0);
            expect(loginWithCredentials).not.toHaveBeenCalled();
            if (decision === 'continue') {
                const start = new URL(String(location.assign.mock.calls[0]?.[0]));
                expect(start.origin + start.pathname).toBe(`${gateway}/v1/auth/mtls/start`);
                expect(start.searchParams.get('returnTo')).toBe('https://app.example.test/mtls');
                expect(start.searchParams.get('expectedHomeServerIdentityId')).toBe(serverIdentityId);
                const pending = await TokenStorage.readPendingExternalAuthStateForServerUrl(gateway, { serverId: home.id });
                expect(pending.value).toMatchObject({ provider: 'mtls', serverUrl: gateway, proof: expect.any(String) });
                expect(start.searchParams.get('proofHash'))
                    .toBe(encodeHex(await digest('SHA-256', new TextEncoder().encode(pending.value!.proof!))).toLowerCase());

                // Returning after a failed browser navigation has no callback to clear the old proof.
                confirmGateway();
                expect(await signIn()).toEqual({ kind: 'handled' });
                expect(location.assign).toHaveBeenCalledTimes(2);
                const retry = new URL(String(location.assign.mock.calls[1]?.[0]));
                expect(retry.origin + retry.pathname).toBe(start.origin + start.pathname);
                expect(retry.searchParams.get('proofHash')).not.toBe(start.searchParams.get('proofHash'));
                const replacement = await TokenStorage.readPendingExternalAuthStateForServerUrl(gateway, { serverId: home.id });
                expect(retry.searchParams.get('proofHash'))
                    .toBe(encodeHex(await digest('SHA-256', new TextEncoder().encode(replacement.value!.proof!))).toLowerCase());
            } else {
                const pending = await TokenStorage.readPendingExternalAuthStateForServerUrl(gateway, { serverId: home.id });
                expect(pending.value).toBeNull();
            }
        } finally {
            Platform.OS = originalOs;
            vi.unstubAllGlobals();
            storage.restore();
            locks.restore();
            if (decision !== 'Home changed') await removeServerProfile(home.id);
        }
    });

    it.each([
        { label: 'a member', answer: 'unreadable', approve: true, invitationToken: undefined },
        { label: 'an invitation', answer: 'unreadable', approve: true, invitationToken: 'invitation-secret' },
        { label: 'an invitation after Cancel', answer: 'unreadable', approve: false, invitationToken: 'invitation-secret' },
        { label: 'an invitation at a gateway of another Home', answer: 'another Home', approve: true, invitationToken: 'invitation-secret' },
        { label: 'a saved Account', answer: 'unreadable', approve: true, connect: 'same Home' },
        { label: 'a saved Account at another kept Home', answer: 'unreadable', approve: true, connect: 'another Home' },
    ] satisfies ReadonlyArray<{ label: string; answer: string; approve: boolean; invitationToken?: string; connect?: string }>)('prepares the Team at the kept address before the browser opens an unreadable gateway for $label', async ({ label, answer, approve, invitationToken, connect }: {
        label: string; answer: string; approve: boolean; invitationToken?: string; connect?: string;
    }) => {
        const suffix = label.toLowerCase().replaceAll(' ', '-');
        const serverIdentityId = `srv_team_mixed_${suffix}`;
        const gateway = `https://${suffix}.team-gateway.example.test:8443/happier`;
        const kept = connect ? `http://192.168.40.${connect === 'same Home' ? 21 : 22}:9443` : `https://${suffix}.kept-team-address.example.test:9443/other`;
        const home = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: serverIdentityId, revision: 1, canonicalServerUrl: gateway,
                endpoints: [{ kind: 'https', url: gateway }, { kind: 'iroh', endpointId: 'a'.repeat(64) }] },
            source: 'url',
            descriptorAuthority: 'current_connection_observation',
            addressSelection: { serverIdentityId, enteredUrl: kept, canonicalServerUrl: gateway, useCanonical: false },
        });
        const saved = { kind: 'saved_profile' as const, profileRef: home.id };
        const originalOs = Platform.OS;
        Platform.OS = 'web';
        const location = { origin: 'https://app.example.test', assign: vi.fn() };
        vi.stubGlobal('location', location);
        vi.stubGlobal('window', { location });
        const storage = installLocalStorageMock();
        const locks = installWebLockManagerMock();
        vi.mocked(Modal.confirm).mockImplementationOnce(async (_title, message) => {
            expect(message).toContain(gateway);
            return approve;
        });
        if (connect) expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id },
            { token: createAccountTokenForTests('team-member') })).toBe(true);
        const connectAction = { id: 'connect', mode: 'keyed' } as const;
        const prepared: Array<Readonly<{ url: string; body: unknown }>> = [];
        boundary.request.mockImplementation(async (input, init) => {
            const url = String(input);
            if (url.startsWith(gateway)) {
                if (answer === 'unreadable') throw new TypeError('Failed to fetch');
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_other_home' } } });
            }
            if (url.endsWith('/v1/auth/mtls/start')) {
                prepared.push({ url, body: JSON.parse(String(init?.body)) });
                return Response.json(connect ? { startUrl: '/v1/auth/mtls/start?handoffReference=mtls-handoff-1' } : {
                    startUrl: '/v1/auth/mtls/start?admissionReference=mtls-admission-1', admissionReference: 'mtls-admission-1',
                });
            }
            return Response.json({ features: {}, capabilities: { serverIdentity: {
                serverIdentityId: connect === 'another Home' ? 'srv_other_home' : serverIdentityId,
            } } });
        });
        try {
            const signIn = executeHomeAuthentication({
                request: { ...request, ...(connect ? { method: { id: 'mtls', enabledActions: [connectAction] }, action: connectAction } : {}),
                    authority: { purpose: 'home', target: saved }, intendedHome: saved },
                loginWithCredentials: vi.fn(),
                returnTo: '/teams/team-1/sign-in',
                confirmCertificateGateway: true,
                teamAdmission: { teamId: 'team-1', ...(invitationToken ? { invitationToken } : {}) },
            });
            if (connect === 'another Home') expect(await signIn).toMatchObject({ kind: 'certificate_failed', reason: 'request_failed' });
            else expect(await signIn).toEqual(answer === 'another Home'
                ? { kind: 'certificate_failed', reason: 'destination_unavailable' } : { kind: 'handled' });
            const pending = await TokenStorage.readPendingExternalAuthStateForServerUrl(gateway, { serverId: home.id });
            if (!approve || answer === 'another Home' || connect === 'another Home') {
                expect(prepared).toEqual([]);
                expect(location.assign).not.toHaveBeenCalled();
                expect(pending.value).toBeNull();
                return;
            }
            expect(prepared).toEqual([{ url: `${kept}/v1/auth/mtls/start`, body: {
                returnTo: 'https://app.example.test/mtls',
                proofHash: expect.stringMatching(/^[0-9a-f]{64}$/),
                teamId: 'team-1',
                ...(connect ? { purpose: 'account_identity_connect' } : {}),
                ...(invitationToken ? { admission: { kind: 'team_invitation', token: invitationToken } } : {}),
            } }]);
            expect(location.assign).toHaveBeenCalledOnce();
            const start = new URL(String(location.assign.mock.calls[0]?.[0]));
            expect(start.origin + start.pathname).toBe(`${gateway}/v1/auth/mtls/start`);
            expect(Object.fromEntries(start.searchParams)).toEqual({
                ...(connect ? { handoffReference: 'mtls-handoff-1' } : { admissionReference: 'mtls-admission-1' }),
                expectedHomeServerIdentityId: serverIdentityId,
            });
            expect(pending.value).toMatchObject({ provider: 'mtls', teamContinuation: {
                ...(connect ? { purpose: 'account_identity_connect' } : { purpose: 'team_admission', admissionReference: 'mtls-admission-1' }),
                teamId: 'team-1', homeServerIdentityId: serverIdentityId,
            } });
        } finally {
            Platform.OS = originalOs;
            vi.unstubAllGlobals();
            storage.restore();
            locks.restore();
            await removeServerProfile(home.id);
        }
    });

    it('uses the certificate bound to the kept advertised address', async () => {
        const serverIdentityId = 'srv_kept_native_certificate';
        const named = 'https://named-native.example.test';
        const kept = `${named}:8443`;
        boundary.approvedCertificateOrigin.current = new URL(kept).origin;
        const home = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: serverIdentityId, revision: 1, canonicalServerUrl: named,
                endpoints: [{ kind: 'https', url: named }, { kind: 'https', url: kept }] },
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

    it('exchanges the browser certificate code over the permitted Iroh route for the entered Account Service', async () => {
        const serverIdentityId = 'srv_directory_cert_iroh';
        const { service, intent, returnTo } = directoryIntent(serverIdentityId);
        const gateway = 'https://directory-iroh-cert.example.test:9443/certificates';
        const loopback = 'http://127.0.0.1:49162';
        const endpointId = 'a'.repeat(64);
        const descriptor = {
            v: 1 as const, homeServerIdentityId: serverIdentityId, revision: 1, canonicalServerUrl: serviceEndpoint,
            endpoints: [{ kind: 'https' as const, url: gateway }, { kind: 'iroh' as const, endpointId }],
        };
        const profile = await adoptHomeProfile({ descriptor, source: 'url', descriptorAuthority: 'current_connection_observation' });
        const ensureHomeTunnel = vi.fn(async () => ({
            leaseId: 'directory-browser-lease', homeServerIdentityId: serverIdentityId, homeEndpointId: endpointId,
            runtimeOrigin: loopback, carrier: 'iroh' as const, observedPath: 'direct' as const, startedAtMs: 1,
        }));
        const releaseHomeTunnel = vi.fn(async () => {});
        getIrohHomeTunnelRuntime({ native: { ensureHomeTunnel, releaseHomeTunnel } });
        const confirm = vi.mocked(Modal.confirm);
        confirm.mockResolvedValueOnce(true);
        const claims: string[] = [];
        const token = createAccountTokenForTests('directory-iroh-account');
        const target = { endpoint: serviceEndpoint, serverIdentityId };
        boundary.request.mockImplementation(async (requestUrl, init) => {
            const url = String(requestUrl);
            if (url.endsWith('/v1/auth/mtls/claim')) {
                claims.push(url);
                expect(new Headers(init?.headers).has(admissionHeader)).toBe(false);
                expect(JSON.parse(String(init?.body))).toMatchObject({ purpose: 'account_directory', code: 'iroh-return-code' });
                return Response.json({ success: true, token });
            }
            if (url === loopback + '/v1/features') return Response.json({
                features: {}, capabilities: { serverIdentity: { serverIdentityId }, server: { canonicalServerUrl: serviceEndpoint } },
            });
            if (url === loopback + '/health' || url === loopback + '/v1/auth/ping') return Response.json({});
            return new Response('No required SSL certificate was sent', { status: 400, headers: { 'content-type': 'text/html' } });
        });
        try {
            const started = await beginAccountDirectoryCertificateSignIn({
                service: { ...service, snapshot: { status: 'ready', features: {
                    ...service.snapshot.features, homeConnectionDescriptor: descriptor,
                } } },
                intent, returnTo,
            });
            if (started.kind !== 'browser') throw new Error('Expected browser handoff');
            const start = new URL(started.url);
            expect(start.origin + start.pathname).toBe(gateway + '/v1/auth/mtls/start');
            const callback = Object.fromEntries(new URL(start.searchParams.get('returnTo')!).searchParams);
            await expect(completeAccountDirectoryCertificateReturn({ ...callback, code: 'iroh-return-code' })).resolves.toMatchObject({
                kind: 'authenticated', destination: { params: { accountServiceEndpoint: serviceEndpoint } },
            });
            expect(ensureHomeTunnel).toHaveBeenCalledOnce();
            expect(claims).toEqual([loopback + '/v1/auth/mtls/claim']);
            expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toMatchObject({ token });
            expect(releaseHomeTunnel).toHaveBeenCalledWith('directory-browser-lease');
        } finally {
            await TokenStorage.clearPendingAccountDirectoryAuth(target);
            await disposeIrohHomeTunnelRuntime();
            await removeServerProfile(profile.id);
            confirm.mockReset();
        }
    });

    it.each([
        { entry: 'explicit', fromAnnouncement: false, needsRetry: false, createPlainAfterReturn: false },
        { entry: 'advertised', fromAnnouncement: true, needsRetry: true, createPlainAfterReturn: false },
        { entry: 'reopened', fromAnnouncement: true, needsRetry: false, createPlainAfterReturn: true },
        { entry: 'link-only saved Home', fromAnnouncement: true, needsRetry: false, createPlainAfterReturn: false },
        { entry: 'advisory automatic address', fromAnnouncement: true, needsRetry: false, createPlainAfterReturn: false },
        { entry: 'established Home declaring the gateway', fromAnnouncement: true, needsRetry: false, createPlainAfterReturn: true },
    ])('exchanges the browser certificate code at the entered Account Service ($entry)', async ({
        entry, fromAnnouncement, needsRetry, createPlainAfterReturn,
    }) => {
        const serverIdentityId = 'srv_directory_cert_' + entry.replace(/[^a-z]+/gi, '_');
        const { service, intent, returnTo } = directoryIntent(serverIdentityId);
        const canonicalServerUrl = entry === 'advisory automatic address' ? serviceEndpoint : 'https://directory-canonical.example.test';
        const gateway = 'https://directory-cert.example.test:9443/certificates';
        const enteredEndpoint = fromAnnouncement ? serviceEndpoint : gateway;
        const features = buildServerFeaturesResponse();
        const advisoryAddress = 'https://other-certificate-service.example.test';
        if (entry === 'link-only saved Home' || entry === 'established Home declaring the gateway') {
            const advisory = entry === 'link-only saved Home';
            const { adoptHomeProfile: adopt, removeServerProfile: remove } = await import('@/sync/domains/server/serverProfiles');
            const profile = await adopt({
                descriptor: { v: 1, revision: 1, homeServerIdentityId: serverIdentityId, canonicalServerUrl,
                    endpoints: [{ kind: 'https', url: advisory ? advisoryAddress : gateway }] },
                source: advisory ? 'qr' : 'url',
                descriptorAuthority: advisory ? 'advisory' : 'current_connection_observation',
            });
            onTestFinished(async () => { await remove(profile.id); });
        }
        const claims: { endpoint: string; sameCode: boolean; createPlain: boolean }[] = [];
        const token = createAccountTokenForTests('expected-certificate-account');
        let advertisedGateway = gateway;
        let afterBrowserHandoff = false;
        let offline = false;
        const entryEndpoints: string[] = [];
        boundary.request.mockImplementation(async (requestUrl, init) => {
            const url = new URL(String(requestUrl));
            // The browser has the certificate. The App can only exchange the code at the entered service.
            if (fromAnnouncement && afterBrowserHandoff && url.href.startsWith(gateway + '/')) {
                return new Response('No required SSL certificate was sent', {
                    status: 400, headers: { 'content-type': 'text/html' },
                });
            }
            if (url.pathname.endsWith('/v1/features')) {
                if (offline) return new Response(null, { status: 503 });
                return Response.json({
                    ...features,
                    capabilities: {
                        ...features.capabilities,
                        server: { ...features.capabilities.server, canonicalServerUrl },
                        serverIdentity: { serverIdentityId },
                        accountDirectory: service.capability,
                    },
                    homeConnectionDescriptor: {
                        v: 1, revision: 1, homeServerIdentityId: serverIdentityId, canonicalServerUrl,
                        endpoints: [{ kind: 'https', url: advertisedGateway }],
                    },
                });
            }
            if (url.pathname.endsWith('/v1/auth/entry')) {
                entryEndpoints.push(url.href.replace(/\/v1\/auth\/entry$/, ''));
                return Response.json({
                    v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
                    actions: ['login', 'provision'].map(action => ({
                        kind: 'authenticate', methodId: 'mtls', action, mode: 'keyless', origin: 'home',
                        presentation: { displayName: 'Certificate' },
                    })),
                });
            }
            if (url.pathname.endsWith('/health')) return Response.json({});
            expect(url.pathname.endsWith('/v1/auth/mtls/claim')).toBe(true);
            const body = JSON.parse(String(init?.body)) as { code?: string; provisionPlain?: boolean };
            claims.push({
                endpoint: url.href.replace(/\/v1\/auth\/mtls\/claim$/, ''),
                sameCode: body.code === 'gateway-return-code',
                createPlain: body.provisionPlain === true,
            });
            return createPlainAfterReturn && !body.provisionPlain
                ? Response.json({ error: 'keyed-authentication-required' }, { status: 403 })
                : Response.json({ success: true, token });
        });
        const discovered = await accountDirectoryAuthClient.discoverAuthenticationMethods({ endpointUrl: enteredEndpoint });
        if (discovered.kind !== 'supported_account_service') throw new Error(discovered.kind);
        expect(discovered.canonicalServerUrl).toBe(canonicalServerUrl);
        expect(discovered.snapshot.features.homeConnectionDescriptor?.endpoints[0]).toEqual({ kind: 'https', url: gateway });

        const confirm = vi.mocked(Modal.confirm);
        confirm.mockClear();
        const managedPolicyListener = boundary.managed.changed;
        try {
            if (fromAnnouncement) confirm.mockImplementationOnce(async (_title, body) => {
                expect(body).toContain(gateway);
                return true;
            });
            const started = await beginAccountDirectoryCertificateSignIn({
                service: createVerifiedAccountServiceAuthority(discovered), intent, returnTo,
            });
            if (started.kind !== 'browser') throw new Error('Browser certificate sign-in did not start');
            const startUrl = new URL(started.url);
            expect.soft(startUrl.origin + startUrl.pathname).toBe(gateway + '/v1/auth/mtls/start');
            expect.soft(confirm.mock.calls.length).toBe(fromAnnouncement ? 1 : 0);

            const callback = new URL(startUrl.searchParams.get('returnTo')!);
            const pendingTarget = { endpoint: enteredEndpoint, serverIdentityId };
            expect(callback.searchParams.has('certificateUrl')).toBe(false);
            expect(callback.searchParams.get('accountServiceEndpoint')).toBe(enteredEndpoint);
            advertisedGateway = 'https://changed-cert.example.test';
            afterBrowserHandoff = true;
            if (entry === 'advisory automatic address') {
                const profile = await adoptHomeProfile({
                    descriptor: { v: 1, revision: 1, homeServerIdentityId: serverIdentityId, canonicalServerUrl,
                        endpoints: [{ kind: 'https', url: advisoryAddress }] },
                    source: 'qr', descriptorAuthority: 'advisory',
                    addressSelection: { serverIdentityId, canonicalServerUrl, enteredUrl: advisoryAddress,
                        useCanonical: false, selectedBy: 'automatic' },
                });
                onTestFinished(async () => { await removeServerProfile(profile.id); });
            }
            offline = needsRetry;
            const onRetry = vi.fn(async () => {
                expect(claims).toEqual([]);
                offline = false;
            });
            // Reopen the app with its storage intact and no live sign-in state.
            if (entry === 'reopened') vi.resetModules();
            const { completeAccountDirectoryCertificateReturn: resume } =
                await import('@/auth/accountDirectory/accountDirectoryCertificateSignIn');
            const { chooseReturningCertificateAccountCreation } =
                await import('@/components/account/auth/accountServiceAuthenticationActions');
            if (createPlainAfterReturn) confirm.mockImplementationOnce(async title => {
                expect(title).toBe(t('welcome.certificateNoAccountTitle'));
                return true;
            });
            const result = await resume({
                ...Object.fromEntries(callback.searchParams), code: 'gateway-return-code',
            }, undefined, onRetry, chooseReturningCertificateAccountCreation);
            expect.soft(boundary.request.mock.calls.map(([url]) => new URL(String(url)).origin)).not.toContain(advisoryAddress);
            expect.soft(claims).toEqual([
                { endpoint: enteredEndpoint, sameCode: true, createPlain: false },
                ...(createPlainAfterReturn ? [{ endpoint: enteredEndpoint, sameCode: true, createPlain: true }] : []),
            ]);
            expect(onRetry).toHaveBeenCalledTimes(needsRetry ? 1 : 0);
            expect(confirm).toHaveBeenCalledTimes(Number(fromAnnouncement) + Number(createPlainAfterReturn));
            expect(entryEndpoints).toEqual(createPlainAfterReturn ? [enteredEndpoint, enteredEndpoint] : [enteredEndpoint]);
            expect(await TokenStorage.getPendingAccountDirectoryAuth(pendingTarget)).toBeNull();
            if (fromAnnouncement) {
                expect(await TokenStorage.accountDirectoryAuthCredentials.get({
                    endpoint: gateway, serverIdentityId,
                })).toBeNull();
                const probes = boundary.request.mock.calls.map(([url]) => String(url)).filter(url => url.endsWith('/v1/features'));
                expect(probes.filter(url => url === gateway + '/v1/features')).toHaveLength(1);
                expect(probes.every(url => !url.includes('changed-cert.example.test'))).toBe(true);
            }
            expect(result).toMatchObject({
                kind: 'authenticated', destination: { params: { accountServiceEndpoint: enteredEndpoint } },
            });
            expect(await TokenStorage.accountDirectoryAuthCredentials.get({
                endpoint: enteredEndpoint, serverIdentityId,
            })).toMatchObject({ token });
        } finally {
            boundary.managed.changed = managedPolicyListener;
            confirm.mockReset();
        }
    });
});

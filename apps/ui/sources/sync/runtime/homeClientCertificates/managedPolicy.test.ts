import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HomeClientCertificateNative } from './types';

const boundary = vi.hoisted(() => ({
    readManagedOrganizationPolicy: vi.fn(),
    choose: vi.fn<HomeClientCertificateNative['choose']>(),
    cancel: vi.fn<HomeClientCertificateNative['cancel']>(async () => {}),
    readBinding: vi.fn<HomeClientCertificateNative['readBinding']>(async () => null),
    removeBinding: vi.fn<HomeClientCertificateNative['removeBinding']>(),
    readManagedBinding: vi.fn(),
    prepareManagedBinding: vi.fn(),
    prepareBinding: vi.fn<(origin: string) => Promise<{ status: string; bindingId?: string }>>(),
    startEndpoint: vi.fn(async (_origin: string, bindingId: string) => ({ handle: bindingId, port: 49_151, capability: 'local-header' })),
    stopEndpoint: vi.fn(async () => {}),
    isEndpointListening: vi.fn(async () => true),
    addListener: vi.fn((_event: string, _listener: (payload?: { origin: string; managedHomeGrantAvailable?: true }) => void) => ({ remove() {} })),
}));
const platform = vi.hoisted((): { os: 'android' | 'ios'; isDevice: boolean } => ({
    os: 'android',
    isDevice: true,
}));

vi.mock('./native', () => ({ homeClientCertificateNative: boundary }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { get OS() { return platform.os; } },
        AppState: { currentState: 'active' },
    });
});
vi.mock('expo-device', async (importOriginal) => ({
    ...await importOriginal<typeof import('expo-device')>(),
    get isDevice() { return platform.isDevice; },
}));

const home = 'https://company.example.test:8443/home';
const service = 'https://company.example.test:8443/account';
const alternate = 'https://company.example.test:9443/home';
const raw = JSON.stringify({
    schemaVersion: 4,
    organization: 'Example',
    home: { url: home, locked: true, clientCertificate: { reference: 'home-grant', locked: true } },
    accountService: { url: service, locked: true, clientCertificate: { reference: 'service-grant', locked: true } },
});

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    platform.os = 'android';
    platform.isDevice = true;
    boundary.readManagedOrganizationPolicy.mockResolvedValue(raw);
    boundary.readManagedBinding.mockResolvedValue(null);
    boundary.prepareBinding.mockResolvedValue({ status: 'unbound' });
    boundary.prepareManagedBinding.mockImplementation(async (_origin, reference, _locked, policy, scope) => (
        policy === raw && (scope === 'home' ? reference === 'home-grant' : scope === 'accountService' && reference === 'service-grant')
            ? { status: 'ready', bindingId: reference }
            : { status: 'failed', code: 'client_certificate_unavailable' }
    ));
});

afterEach(() => vi.unstubAllGlobals());

describe('managed phone Home certificate admission', () => {
    it.each(['before', 'after'] as const)(
        'clears a removed personal certificate and keeps the managed failure when the change event arrives %s completion',
        async delivery => {
            const { createHomeClientCertificateSelection } = await import('./selection');
            const runtime = await import('./runtime');
            const origin = new URL(home).origin;
            const personal = { status: 'available', label: 'Personal', issuer: null, expiresAt: null, managed: false, locked: false } as const;
            const failure = { code: 'client_certificate_expired' } as const;
            boundary.readManagedOrganizationPolicy.mockResolvedValue(JSON.stringify({
                ...JSON.parse(raw),
                home: { url: home, locked: false, clientCertificate: { reference: 'home-grant', locked: false } },
            }));
            boundary.readManagedBinding.mockResolvedValue({ status: 'failed', ...failure });
            let saved = true;
            const native = runtime.resolveHomeClientCertificateControlNative();
            if (!native) throw new Error('Expected native Home certificate controls');
            boundary.readBinding.mockImplementation(async () => saved ? personal : null);
            boundary.removeBinding.mockImplementation(async () => {
                saved = false;
                if (delivery === 'before') {
                    bindingChanged({ origin });
                    await vi.waitFor(() => expect(selection.getSnapshot().failure).toEqual(failure));
                }
                return { status: 'removed', previousBindingId: null };
            });
            const selection = createHomeClientCertificateSelection({
                origin, native, mode: 'saved', nextAttemptId: () => 'trial',
                readBinding: runtime.readHomeClientCertificateBinding,
                isLocked: runtime.isManagedHomeClientCertificateLocked,
                removeSaved: () => runtime.removeHomeClientCertificate(home),
            });
            const stop = selection.observe();
            function bindingChanged(event: { origin: string }) {
                const listener = boundary.addListener.mock.calls.find(([name]) => name === 'bindingChanged')?.[1];
                if (!listener) throw new Error('Expected subscription to native binding changes');
                listener(event);
            }
            try {
                await vi.waitFor(() => expect(selection.getSnapshot().binding).toEqual(personal));
                await selection.remove();
                if (delivery === 'after') bindingChanged({ origin });
                await vi.waitFor(() => expect(selection.getSnapshot()).toMatchObject({
                    binding: null, phase: 'idle', failure,
                }));
            } finally {
                stop();
                boundary.readBinding.mockReset().mockResolvedValue(null);
                boundary.removeBinding.mockReset();
            }
        },
    );

    it.each(['staged', 'password', 'picker'] as const)('discards the %s trial when the Home certificate locks', async step => {
        const { initializeMobileOrganizationPolicy, subscribeToHomeCertificatePolicy } = await import('@/sync/domains/organizationPolicy/organizationPolicy');
        const { createHomeClientCertificateSelection } = await import('./selection');
        const runtime = await import('./runtime');
        const origin = new URL(home).origin;
        const personal = { status: 'available', label: 'Personal', issuer: null, expiresAt: null, managed: false, locked: false } as const;
        const unlocked = JSON.stringify({
            ...JSON.parse(raw),
            home: { url: home, locked: true, clientCertificate: { reference: 'home-grant', locked: false } },
        });
        boundary.readManagedOrganizationPolicy.mockResolvedValue(unlocked);
        await initializeMobileOrganizationPolicy();
        const policyChanged = boundary.addListener.mock.calls.find(([event]) => event === 'managedOrganizationPolicyChanged')?.[1];
        const native = runtime.resolveHomeClientCertificateControlNative();
        if (!policyChanged || !native) throw new Error('Expected native Home certificate controls and policy events');
        async function publishPolicy(value: string) {
            boundary.readManagedOrganizationPolicy.mockResolvedValue(value);
            policyChanged!();
            await initializeMobileOrganizationPolicy();
        }

        let attempts = 0;
        const selection = createHomeClientCertificateSelection({
            origin, native, mode: 'connect', nextAttemptId: () => String(++attempts),
            isLocked: runtime.isManagedHomeClientCertificateLocked, observePolicy: subscribeToHomeCertificatePolicy,
            readBinding: runtime.readHomeClientCertificateBinding,
        });
        const stop = selection.observe();
        const chosen = { status: 'selected', binding: personal } as const;
        let finishPicker: (() => void) | undefined;
        boundary.choose.mockResolvedValue(chosen);
        try {
            await expect(selection.choose()).resolves.toBe('selected');
            expect(selection.getSnapshot().candidate).toEqual(personal);

            let pending: ReturnType<typeof selection.choose> | undefined;
            if (step === 'password') {
                boundary.choose.mockResolvedValueOnce({ status: 'password_required' });
                pending = selection.choose();
                await vi.waitFor(() => expect(selection.getSnapshot().phase).toBe('password_required'));
            } else if (step === 'picker') {
                boundary.choose.mockImplementationOnce(() => new Promise(resolve => { finishPicker = () => resolve(chosen); }));
                pending = selection.choose();
                expect(selection.getSnapshot().phase).toBe('choosing');
            }

            await publishPolicy(raw);
            expect(selection.getSnapshot()).toMatchObject({
                policyLocked: true, phase: 'idle', candidate: null, certificateAttempt: null,
            });
            expect(selection.takeCertificateAttempt()).toBeNull();
            expect(boundary.cancel).toHaveBeenCalledWith(origin, '1');
            if (pending) {
                expect(boundary.cancel).toHaveBeenCalledWith(origin, '2');
                await expect(pending).resolves.toBe('cancelled');
            }
            await expect(selection.choose()).resolves.toBe('failed');

            await publishPolicy(unlocked);
            finishPicker?.();
            await Promise.resolve();
            expect(selection.getSnapshot()).toMatchObject({ policyLocked: false, phase: 'idle', candidate: null });
            await expect(selection.choose()).resolves.toBe('selected');
            expect(selection.takeCertificateAttempt()).not.toBeNull();
        } finally {
            selection.discard();
            stop();
            boundary.choose.mockReset();
        }
    });

    it('updates the visible certificate lock on the native policy event before a grant is returned', async () => {
        const { act } = await import('react-test-renderer');
        const { renderHook } = await import('@/dev/testkit');
        const { initializeMobileOrganizationPolicy } = await import('@/sync/domains/organizationPolicy/organizationPolicy');
        const { useHomeClientCertificate } = await import('@/hooks/home/useHomeClientCertificate');
        boundary.readManagedOrganizationPolicy.mockResolvedValue(null);
        await initializeMobileOrganizationPolicy();
        const selected = await renderHook(() => useHomeClientCertificate({ address: home, mode: 'saved', enabled: true }));
        const other = await renderHook(() => useHomeClientCertificate({ address: alternate, mode: 'saved', enabled: true }));
        const otherBefore = other.getCurrent();
        const grant = { status: 'available', label: 'Managed grant', issuer: 'Fixture CA', expiresAt: null, managed: true, locked: true };
        let settleGrant!: (value: unknown) => void;
        boundary.readManagedBinding.mockImplementationOnce(() => new Promise(resolve => { settleGrant = resolve; }));
        const nativePolicyChanged = boundary.addListener.mock.calls.find(([event]) => event === 'managedOrganizationPolicyChanged')?.[1];
        if (!nativePolicyChanged) throw new Error('Managed policy event listener was not registered');
        async function publishPolicy(value: string | null) {
            boundary.readManagedOrganizationPolicy.mockResolvedValue(value);
            await act(async () => {
                nativePolicyChanged?.();
                await initializeMobileOrganizationPolicy();
            });
        }

        try {
            expect(selected.getCurrent()).toMatchObject({ locked: false, binding: null });
            await publishPolicy(raw);
            expect(selected.getCurrent()).toMatchObject({ locked: true, binding: null });
            expect(other.getCurrent()).toBe(otherBefore);
            const locked = selected.getCurrent();
            await publishPolicy(raw);
            expect(selected.getCurrent()).toBe(locked);

            await publishPolicy(null);
            expect(selected.getCurrent()).toMatchObject({ locked: false, binding: null });
            const withdrawn = selected.getCurrent();
            await act(async () => {
                settleGrant(grant);
            });
            expect(selected.getCurrent()).toBe(withdrawn);

            boundary.readManagedBinding.mockResolvedValue(grant);
            await publishPolicy(raw);
            expect(selected.getCurrent()).toMatchObject({ locked: true, binding: grant });
            const available = selected.getCurrent();
            await publishPolicy(raw + '\n');
            expect(selected.getCurrent()).toBe(available);

            boundary.readManagedBinding.mockResolvedValue({ status: 'failed', code: 'client_certificate_revoked' });
            await publishPolicy(raw + '\n\n');
            expect(selected.getCurrent()).toMatchObject({
                locked: true, binding: null, failure: { code: 'client_certificate_revoked' },
            });
            expect(other.getCurrent()).toBe(otherBefore);
        } finally {
            await selected.unmount();
            await other.unmount();
        }
    });

    it('switches the active Home on a lock-only policy change and restores the retained choice on unlock', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPY_STORAGE_SCOPE', 'mobile-organization-policy-home-lock');
        const { initializeMobileOrganizationPolicy } = await import('@/sync/domains/organizationPolicy/organizationPolicy');
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const unlocked = JSON.stringify({ schemaVersion: 4, organization: 'Example', home: { url: home, locked: false } });
        const locked = JSON.stringify({ schemaVersion: 4, organization: 'Example', home: { url: home, locked: true } });
        boundary.readManagedOrganizationPolicy.mockResolvedValue(unlocked);
        await initializeMobileOrganizationPolicy();
        const moved = await profiles.upsertServerProfile({ serverUrl: 'https://moved.example.test' });
        const retained = await profiles.upsertServerProfile({ serverUrl: alternate });
        await profiles.setActiveServerId(retained.id);
        expect(profiles.getActiveServerSnapshot().serverUrl).toBe(alternate);

        const selected: string[] = [];
        const unsubscribe = profiles.subscribeActiveServer(snapshot => selected.push(snapshot.serverUrl));
        const nativePolicyChanged = boundary.addListener.mock.calls.find(([event]) => event === 'managedOrganizationPolicyChanged')?.[1];
        if (!nativePolicyChanged) throw new Error('Managed policy event listener was not registered');
        async function publishPolicy(value: string) {
            boundary.readManagedOrganizationPolicy.mockResolvedValue(value);
            nativePolicyChanged!();
            await initializeMobileOrganizationPolicy();
        }
        try {
            await publishPolicy(locked);
            expect(profiles.getActiveServerSnapshot().serverUrl).toBe(home);
            expect(selected).toEqual([home]);
            const snapshot = profiles.getActiveServerSnapshot();
            await publishPolicy(locked + '\n');
            expect(profiles.getActiveServerSnapshot()).toBe(snapshot);
            expect(selected).toEqual([home]);

            await publishPolicy(JSON.stringify({ schemaVersion: 4, organization: 'Example', home: { url: moved.serverUrl, locked: true } }));
            expect(profiles.getActiveServerSnapshot().serverId).toBe(moved.id);
            expect(selected).toEqual([home, moved.serverUrl]);

            await publishPolicy(unlocked);
            expect(profiles.getActiveServerSnapshot().serverId).toBe(retained.id);
            expect(selected).toEqual([home, moved.serverUrl, alternate]);
        } finally {
            unsubscribe();
            profiles.resetServerProfilesRuntimeForTests();
            vi.unstubAllEnvs();
        }
    });

    it('publishes the affected origin when the managed certificate takes precedence', async () => {
        const { initializeMobileOrganizationPolicy } = await import('@/sync/domains/organizationPolicy/organizationPolicy');
        const runtime = await import('./runtime');
        const selectedOrigin = new URL(home).origin;
        boundary.readManagedOrganizationPolicy.mockResolvedValue(null);
        boundary.prepareBinding.mockImplementation(async origin => ({
            status: 'ready', bindingId: origin === selectedOrigin ? 'personal' : 'unrelated-personal',
        }));
        const previous = await runtime.prepareHomeClientCertificateEndpoint(home, null);
        const unrelated = await runtime.prepareHomeClientCertificateEndpoint(alternate, null);
        expect(previous?.bindingId).toBe('personal');
        expect(unrelated?.bindingId).toBe('unrelated-personal');

        const changes: string[] = [];
        const unsubscribe = runtime.subscribeHomeClientCertificateEndpointRecovery(change => {
            if ('origin' in change) changes.push(change.origin);
        });
        try {
            const nativePolicyChanged = boundary.addListener.mock.calls.find(([event]) => event === 'managedOrganizationPolicyChanged')?.[1];
            if (!nativePolicyChanged) throw new Error('Managed policy event listener was not registered');
            boundary.readManagedOrganizationPolicy.mockResolvedValue(raw);
            nativePolicyChanged();
            await initializeMobileOrganizationPolicy();
            expect(changes).toEqual([selectedOrigin]);
            const next = await runtime.prepareHomeClientCertificateEndpoint(home, null);
            try {
                expect(next?.bindingId).toBe('home-grant');
                expect(unrelated?.endpoint.requestUrl(alternate)).toBe('http://127.0.0.1:49151/home');
            } finally {
                await next?.endpoint.release();
            }
        } finally {
            unsubscribe();
            await previous?.endpoint.release();
            await unrelated?.endpoint.release();
        }
    });

    it('uses the app grant before discovery and keeps other ports and credential purposes separate', async () => {
        const { prepareHomeClientCertificateEndpoint } = await import('./runtime');
        const boundHome = await prepareHomeClientCertificateEndpoint(home, null);
        const { acquireAccountServiceAuthTransport } = await import('@/auth/accountDirectory/accountDirectoryAuthClient');
        const boundService = await acquireAccountServiceAuthTransport({
            serverIdentityId: 'srv_example_service',
            canonicalServerUrl: service,
        }, { runtimeOrigin: service });
        try {
            expect(boundHome?.bindingId).toBe('home-grant');
            expect(boundHome?.endpoint.requestUrl(home + '/v1/features')).toBe('http://127.0.0.1:49151/home/v1/features');
            expect(boundService.transport.certificateEndpoint?.bindingId).toBe('service-grant');
            await expect(prepareHomeClientCertificateEndpoint(alternate, null)).resolves.toBeNull();
        } finally {
            await boundService.close();
            await boundHome?.endpoint.release();
        }
    });

    it('verifies a managed Account Service over its admission at the first public request', async () => {
        const { accountDirectoryAuthClient } = await import('@/auth/accountDirectory/accountDirectoryAuthClient');
        const { buildServerFeaturesResponse } = await import('@/hooks/server/serverFeaturesTestUtils');
        const { resetRuntimeFetch, setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        const observed: Array<{ url: string; admission: string | null }> = [];
        const serverIdentityId = 'srv_managed_account_service';
        const features = buildServerFeaturesResponse();
        setRuntimeFetch(async (input, init) => {
            observed.push({
                url: String(input),
                admission: new Headers(init?.headers).get('x-happier-home-client-certificate-admission'),
            });
            return Response.json({
                ...features,
                capabilities: {
                    ...features.capabilities,
                    server: { canonicalServerUrl: service },
                    serverIdentity: { serverIdentityId },
                },
            });
        });
        try {
            await expect(accountDirectoryAuthClient.verifyEndpoint({ endpointUrl: service, expectedServerIdentityId: serverIdentityId }))
                .resolves.toMatchObject({ kind: 'verified_endpoint', serverIdentityId });
            expect(observed).toEqual([{ url: 'http://127.0.0.1:49151/account/v1/features', admission: 'local-header' }]);
        } finally {
            resetRuntimeFetch();
        }
    });

    it('loads the locked Home address into startup before a discovery request', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SERVER_URL', 'https://other.example.test');
        try {
            const { initializeMobileOrganizationPolicy, readOrganizationPolicy } = await import('@/sync/domains/organizationPolicy/organizationPolicy');
            await initializeMobileOrganizationPolicy();
            const { readConfiguredServerUrlEnv } = await import('@/sync/domains/server/readConfiguredServerUrlEnv');
            expect(readConfiguredServerUrlEnv()).toBe(home);
            expect(readOrganizationPolicy()).toMatchObject({ status: 'loaded', source: { kind: 'android_managed' } });
            expect(boundary.startEndpoint).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('selects the managed Home at credential boot after an earlier profile read', async () => {
        const { getActiveServerSnapshot, setActiveServerId, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
        const previous = await upsertServerProfile({ serverUrl: 'https://previous.example.test', source: 'manual' });
        await setActiveServerId(previous.id);
        expect(getActiveServerSnapshot().serverUrl).toBe(previous.serverUrl);

        const { resolveBootCredentials } = await import('@/boot/resolveBootCredentials');
        await resolveBootCredentials('android');

        expect(getActiveServerSnapshot().serverUrl).toBe(home);
    });

    it('admits an unmanaged phone when the native policy bridge requires zero arguments', async () => {
        platform.os = 'ios';
        vi.stubGlobal('__DEV__', true);
        boundary.readManagedOrganizationPolicy.mockImplementationOnce(async (...args: unknown[]) => {
            if (args.length !== 0) throw new Error('Expected zero arguments for the native policy read');
            return null;
        });
        const { prepareHomeClientCertificateEndpoint } = await import('./runtime');

        await expect(prepareHomeClientCertificateEndpoint(home, null)).resolves.toBeNull();
        expect(boundary.prepareBinding).toHaveBeenCalledWith(
            'https://company.example.test:8443',
            null,
        );
    });

    it.each([true, false])('admits an ordinary Home on an iOS simulator, whose ManagedApp never answers (development build: %s)', async development => {
        platform.os = 'ios';
        platform.isDevice = false;
        vi.stubGlobal('__DEV__', development);
        boundary.readManagedOrganizationPolicy.mockReturnValue(new Promise(() => {}));
        const { initializeMobileOrganizationPolicy } = await import('@/sync/domains/organizationPolicy/organizationPolicy');
        // The boot awaits this read before it selects a Home, so a pending one keeps the App on its opening mark.
        expect(initializeMobileOrganizationPolicy()).toBeUndefined();
        const { prepareHomeClientCertificateEndpoint } = await import('./runtime');

        await expect(prepareHomeClientCertificateEndpoint(home, null)).resolves.toBeNull();
        expect(boundary.readManagedOrganizationPolicy).not.toHaveBeenCalled();
    });

    it('surfaces a rejected managed policy read and does not prepare an ordinary binding', async () => {
        boundary.readManagedOrganizationPolicy.mockRejectedValueOnce(new Error('Managed settings provider unavailable'));
        const { prepareHomeClientCertificateEndpoint } = await import('./runtime');

        await expect(prepareHomeClientCertificateEndpoint(home, null)).rejects.toMatchObject({
            code: 'organization_policy_invalid',
        });
        expect(boundary.prepareBinding).not.toHaveBeenCalled();
    });

    it('refuses a locked attempt and a missing managed grant before opening an ordinary route', async () => {
        boundary.prepareManagedBinding.mockResolvedValue({ status: 'failed', code: 'client_certificate_unavailable' });
        const { prepareHomeClientCertificateEndpoint } = await import('./runtime');
        const { createHomeCertificateAttempt } = await import('./selection');
        const personal = createHomeCertificateAttempt(new URL(home).origin, 'personal');
        await expect(prepareHomeClientCertificateEndpoint(home, personal))
            .rejects.toMatchObject({ code: 'client_certificate_locked' });
        await expect(prepareHomeClientCertificateEndpoint(home, null))
            .rejects.toMatchObject({ code: 'client_certificate_unavailable' });
        expect(boundary.startEndpoint).not.toHaveBeenCalled();
        expect(boundary.prepareBinding).not.toHaveBeenCalled();
    });
});

it.each(['reference', 'grant', 'unlocked-reference', 'unlocked-first'] as const)('wakes certificate acquisition once when a refused managed Home receives its %s', async repair => {
    const { initializeMobileOrganizationPolicy } = await import('@/sync/domains/organizationPolicy/organizationPolicy');
    const runtime = await import('./runtime');
    const origin = new URL(home).origin;
    const unlocked = repair.startsWith('unlocked');
    const unlockedPolicy = JSON.parse(raw);
    unlockedPolicy.home.locked = false;
    unlockedPolicy.home.clientCertificate.locked = false;
    const updated = JSON.stringify(unlockedPolicy).replace('home-grant', 'replacement');
    if (repair === 'unlocked-first') delete unlockedPolicy.home.clientCertificate;
    if (unlocked) boundary.readManagedOrganizationPolicy.mockResolvedValue(JSON.stringify(unlockedPolicy));
    boundary.prepareManagedBinding.mockResolvedValue({ status: 'failed', code: 'client_certificate_unavailable' });
    if (repair === 'unlocked-first') {
        await expect(runtime.prepareHomeClientCertificateEndpoint(home, null)).resolves.toBeNull();
    } else await expect(runtime.prepareHomeClientCertificateEndpoint(home, null)).rejects.toMatchObject({
        code: 'client_certificate_unavailable',
    });
    const attempts: Array<ReturnType<typeof runtime.prepareHomeClientCertificateEndpoint>> = [];
    const subscribe = runtime.subscribeHomeClientCertificateEndpointRecovery(change => {
        if ('origin' in change && change.origin === origin) {
            attempts.push(runtime.prepareHomeClientCertificateEndpoint(home, null));
        }
    });
    try {
        const callback = (event: string) => boundary.addListener.mock.calls.find(([name]) => name === event)?.[1];
        callback('bindingChanged')?.({ origin });
        const reference = repair === 'grant' ? 'home-grant' : 'replacement';
        boundary.prepareManagedBinding.mockImplementation(async (_origin, selected) => (
            selected === reference
                ? { status: 'ready', bindingId: selected }
                : { status: 'failed', code: 'client_certificate_unavailable' }
        ));
        if (repair !== 'grant') {
            boundary.readManagedOrganizationPolicy.mockResolvedValue(unlocked ? updated : raw.replace('home-grant', reference));
            callback('managedOrganizationPolicyChanged')?.();
            await initializeMobileOrganizationPolicy();
        } else {
            callback('bindingChanged')?.({ origin, managedHomeGrantAvailable: true });
        }
        expect(attempts).toHaveLength(1);
        const prepared = await attempts[0];
        expect(prepared?.bindingId).toBe(reference);
        await prepared?.endpoint.release();
    } finally {
        subscribe();
    }
});

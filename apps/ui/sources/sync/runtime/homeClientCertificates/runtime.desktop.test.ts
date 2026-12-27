import { afterEach, describe, expect, it, vi } from 'vitest';

import { homeConnectionDescriptorFixture } from '@/dev/testkit/fixtures/homeConnectionFixtures';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDesktopHostInternals, desktopHttpFrame } from '@/dev/testkit/harness/desktopHttpHost';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';

// Keep the interactive modal renderer outside this native HTTP boundary test.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const origin = 'https://managed.example.test:8443';
const endpoint = `${origin}/home`;
const policy = JSON.stringify({
    schemaVersion: 4,
    organization: 'Managed Home',
    home: { url: endpoint, locked: true, clientCertificate: { reference: 'os-test-grant', locked: true } },
});

function installDesktop(organizationPolicyJson = policy, http?: (url: string, method: unknown) => ArrayBuffer,
    browserWindow?: object, prepareError?: string) {
    let currentHandle = 'native-lease';
    const secureStorage = createDesktopSecureStorageBoundary();
    const host = createDesktopHostInternals(({ command, args }) => {
        switch (command) {
            case 'desktop_secure_storage_read':
            case 'desktop_secure_storage_write':
            case 'desktop_secure_storage_remove':
                return secureStorage.invoke(command, args);
            case 'desktop_home_certificate_prepare':
                if (prepareError) throw prepareError;
                return { handle: currentHandle, port: 49152, host: true };
            case 'desktop_home_certificate_read':
                return { expiresAt: Date.UTC(2050, 0, 1) };
            case 'desktop_home_certificate_is_listening':
                return true;
            case 'desktop_home_certificate_refresh': {
                const retired = currentHandle;
                currentHandle = 'renewed-lease';
                return [retired];
            }
            case 'desktop_home_certificate_release':
            case 'desktop_home_certificate_socket_open':
            case 'desktop_home_certificate_socket_send':
            case 'desktop_home_certificate_socket_close':
                return null;
            case 'desktop_http_fetch': {
                const { url, method } = args.clientConfig as { url: string; method: unknown };
                return http?.(url, method) ?? desktopHttpFrame({ status: 200, statusText: 'OK', url,
                    headers: [], streamed: false }, 'from host');
            }
            default:
                throw new Error(`Unexpected desktop IPC: ${command}`);
        }
    });
    vi.stubGlobal('__TAURI_INTERNALS__', host.internals);
    const rendererConfig = { __TAURI_INTERNALS__: host.internals,
        __HAPPIER_WEB_RUNTIME_CONFIG__: { organizationPolicyJson, homeClientCertificates: true } };
    if (browserWindow) Object.assign(browserWindow, rendererConfig);
    else {
        vi.stubGlobal('document', {});
        vi.stubGlobal('window', Object.assign(new EventTarget(), rendererConfig));
    }
    return host;
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
});

describe('Tauri managed Home certificate transport', () => {
    it('sends HTTP and Engine.IO polling through the scoped native lease and retains the native upgrade factory', async () => {
        const host = installDesktop();
        const { prepareHomeClientCertificateEndpoint } = await import('./runtime');
        const { canPickHomeCertificateForRepair } = await import('@/components/homes/add/homeCertificateRepairAction');
        const { createHomeTransportFetch } = await import('@/sync/http/createHomeTransportFetch');
        const { resolveSocketIoDial } = await import('@/sync/runtime/socketIoTransports');
        const prepared = await prepareHomeClientCertificateEndpoint(endpoint, null);
        try {
            expect(canPickHomeCertificateForRepair({ address: endpoint, failure: { code: 'client_certificate_required' } })).toBe(false);
            expect(prepared).not.toBeNull();
            if (!prepared) throw new Error('The managed policy did not admit its Home');
            const protectedFetch = createHomeTransportFetch(null, undefined, (headers) => {
                headers.set('Authorization', 'Bearer current');
            }, { certificateEndpoint: prepared });
            const apiResponse = await protectedFetch(`${endpoint}/v1/features`);
            expect(await apiResponse.text()).toBe('from host');

            const dial = resolveSocketIoDial(endpoint, prepared, { tryAllTransports: true });
            expect(dial.endpoint).toBe(endpoint);
            expect(dial.engineOptions).toEqual({ tryAllTransports: true });
            const prepare = new AbortController();
            const socketTransport = await dial.resolveSocketTransport?.(prepare.signal);
            const factory = socketTransport?.websocketFactory;
            if (!factory) throw new Error('The managed socket transport must retain WebSocket upgrade');
            const polling = await socketTransport?.pollingFetch?.(`${endpoint}/v1/updates/?EIO=4&transport=polling`, { redirect: 'error' });
            expect(await polling?.text()).toBe('from host');

            // Engine.IO retires preparation after opening its polling connection, before attempting an upgrade.
            prepare.abort();
            const upgradeUrl = 'wss://managed.example.test:8443/home/v1/updates/?EIO=4&transport=websocket&sid=fixture';
            const upgraded = factory(upgradeUrl) as ReturnType<typeof import('./desktopSocket').createDesktopCertificateSocket>;
            const received = vi.fn();
            upgraded.onmessage = received;
            const channel = await vi.waitFor(() => {
                const open = host.calls.find(call => call.command === 'desktop_home_certificate_socket_open');
                expect(open?.args).toMatchObject({ handle: 'native-lease', url: upgradeUrl, headers: [] });
                return open?.args.channel as { id: number };
            });
            host.deliver(channel.id, { index: 0, message: { type: 'open' } });
            upgraded.send('2probe');
            await vi.waitFor(() => {
                const send = host.calls.find(call => call.command === 'desktop_home_certificate_socket_send');
                expect(send?.args.write).toEqual({ type: 'text', data: '2probe' });
            });
            host.deliver(channel.id, { index: 1, message: { type: 'text', data: '3probe' } });
            expect(received).toHaveBeenCalledWith({ data: '3probe' });
            upgraded.close();
            await vi.waitFor(() => expect(host.calls.some(call => call.command === 'desktop_home_certificate_socket_close')).toBe(true));
            host.deliver(channel.id, { index: 2, message: { type: 'close' } });

            expect(host.calls.filter(call => call.command === 'desktop_http_fetch').map(call => call.args.clientConfig)).toEqual([
                expect.objectContaining({ url: `${endpoint}/v1/features`, certificateLease: 'native-lease',
                    headers: [['authorization', 'Bearer current']], maxRedirections: 0 }),
                expect.objectContaining({ url: `${endpoint}/v1/updates/?EIO=4&transport=polling`, certificateLease: 'native-lease',
                    headers: [], maxRedirections: 0 }),
            ]);
            expect(host.calls.find(call => call.command === 'desktop_home_certificate_prepare')?.args).toEqual({ origin, scope: 'home', address: endpoint, reference: 'os-test-grant' });
        } finally {
            await prepared?.endpoint.release();
        }
    });

    it.each([
        ['client_certificate_unsupported', 'client_certificate_unsupported'],
        ['desktop command failed', 'client_certificate_unavailable'],
    ])('preserves the certificate reason when desktop preparation rejects with %s', async (failure, code) => {
        installDesktop(policy, undefined, undefined, failure);
        const { prepareHomeClientCertificateEndpoint } = await import('./runtime');
        await expect(prepareHomeClientCertificateEndpoint(endpoint, null)).rejects.toMatchObject({ code });
    });

    it('replaces a withdrawn lease on Retry without letting the old endpoint issue again', async () => {
        installDesktop();
        const { prepareHomeClientCertificateEndpoint, refreshHeldDesktopHomeClientCertificate } = await import('./runtime');
        const original = await prepareHomeClientCertificateEndpoint(endpoint, null);
        if (!original) throw new Error('The original managed lease was not admitted');
        try {
            await refreshHeldDesktopHomeClientCertificate(original);
            expect(() => original.endpoint.requestUrl(endpoint)).toThrow('client_certificate_unavailable');

            const renewed = await prepareHomeClientCertificateEndpoint(endpoint, null);
            try {
                expect(renewed?.endpoint.leaseId).toBe('renewed-lease');
                expect(renewed?.bindingId).not.toBe(original.bindingId);
                expect(renewed?.endpoint.requestUrl(endpoint)).toBe(endpoint);
            } finally {
                await renewed?.endpoint.release();
            }
        } finally {
            await original.endpoint.release();
        }
    });

    it('continues automatic certificate sign-in through the approved desktop endpoint', async () => {
        const browser = await installBrowserRuntimeForTests({ url: 'https://tauri.localhost' });
        const homeId = 'srv_desktop_certificate_home';
        const home = {
            kind: 'descriptor',
            authority: 'trusted_enrollment',
            descriptor: homeConnectionDescriptorFixture({
                homeServerIdentityId: homeId,
                canonicalServerUrl: endpoint,
                endpoints: [{ kind: 'https', url: endpoint }],
            }),
        } as const;
        const host = installDesktop(policy, (url, method) => {
            function response(status: number, body: unknown) {
                return desktopHttpFrame({ status, statusText: '', url, headers: [['content-type', 'application/json']], streamed: false }, JSON.stringify(body));
            }
            if (url === `${endpoint}/v1/features`) {
                return response(200, { features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
            }
            if (url === `${endpoint}/health`) return response(200, {});
            expect(url).toBe(`${endpoint}/v1/auth/mtls`);
            expect(method).toBe('POST');
            return response(409, { error: 'restore-required' });
        }, browser.window);
        const { Platform } = await import('react-native');
        const os = Object.getOwnPropertyDescriptor(Platform, 'OS');
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        try {
            const { executeHomeAuthentication } = await import('@/auth/flows/executeHomeAuthentication');
            const loginWithCredentials = vi.fn();
            await expect(executeHomeAuthentication({
                request: {
                    method: { id: 'mtls', enabledActions: [{ id: 'login', mode: 'keyless' }] },
                    action: { id: 'login', mode: 'keyless' },
                    execution: { kind: 'mtls' },
                    authority: { purpose: 'home', target: home },
                    intendedHome: home,
                },
                automatic: true,
                loginWithCredentials,
                returnTo: '/',
            })).resolves.toEqual({ kind: 'certificate_failed', reason: 'restore_required' });
            expect(host.calls.filter(call => call.command === 'desktop_http_fetch'
                && (call.args.clientConfig as { url: string }).url === `${endpoint}/v1/auth/mtls`).map(call => call.args.clientConfig)).toEqual([
                expect.objectContaining({ method: 'POST', certificateLease: 'native-lease', maxRedirections: 0 }),
            ]);
            expect(loginWithCredentials).not.toHaveBeenCalled();
            expect(host.calls.some(call => call.command === 'plugin:opener|open_url')).toBe(false);
        } finally {
            if (os) Object.defineProperty(Platform, 'OS', os);
            browser.restore();
        }
    });
});

describe('Tauri installed-policy admission', () => {
    it('sends no native grant request for a malformed managed policy', async () => {
        const host = installDesktop(JSON.stringify({ ...JSON.parse(policy), unknownField: true }));
        const { prepareHomeClientCertificateEndpoint } = await import('./runtime');
        await expect(prepareHomeClientCertificateEndpoint(endpoint, null)).rejects.toMatchObject({
            code: 'organization_policy_invalid',
        });
        expect(host.calls).toEqual([]);
    });
});

it('answers remote setup over the selected Home transport and leaves a local setup on direct HTTP', async () => {
    const browser = await installBrowserRuntimeForTests({ url: 'https://tauri.localhost' });
    const managed = JSON.parse(policy);
    const host = installDesktop(JSON.stringify({ ...managed, home: { ...managed.home, locked: false } }), (url, method) => {
        const status = method === 'GET';
        expect(new URL(url).pathname).toBe(status ? '/home/v1/auth/request/status' : '/home/v1/auth/response');
        return desktopHttpFrame({ status: 200, statusText: 'OK', url,
            headers: [['content-type', 'application/json']], streamed: false },
        JSON.stringify(status ? { status: 'pending', supportsV2: false } : { success: true }));
    }, browser.window);
    const { Platform } = await import('react-native');
    const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    const { resetRuntimeFetch, setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    const direct = vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const status = url.startsWith('http://127.0.0.1:49153/') ? 200 : 403;
        return Response.json(init?.method === 'POST' ? { success: true } : { status: 'pending', supportsV2: false }, { status });
    });
    setRuntimeFetch(direct);
    try {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
        const { respondToTokenOnlyAuthRequestPrompt } = await import('@/components/systemTasks/approveSystemTaskAuthRequestPrompt');
        const local = 'http://127.0.0.1:49153';
        const accountId = 'account-setup';
        const profile = await upsertServerProfile({ serverUrl: endpoint, source: 'manual' });
        const credentials = { token: createAccountTokenForTests(accountId) };
        expect(await TokenStorage.setCredentialsForServerUrl(endpoint, { serverId: profile.id }, credentials)).toBe(true);
        expect(await TokenStorage.setCredentialsForServerUrl(local, {}, credentials)).toBe(true);
        const localProfile = await upsertServerProfile({ serverUrl: local, source: 'manual' });
        const approve = (relayUrl: string, serverId?: string) => respondToTokenOnlyAuthRequestPrompt({
            approval: { expectedRelayUrl: relayUrl, expectedAccountId: accountId, serverId },
            prompt: { relayUrl, publicKey: 'fixture-key', response: 'fixture-response', cliProvenance: 'managed', cliCommand: null },
            confirmUnmanagedCli: vi.fn(),
            respond: vi.fn(),
        });
        await expect(approve(local)).resolves.toEqual({ approved: true });
        await expect(approve(local, localProfile.id)).resolves.toEqual({ approved: true });
        await expect(approve(endpoint, profile.id)).resolves.toEqual({ approved: true });
        expect(direct.mock.calls.map(([url]) => new URL(String(url)).origin)).toEqual([local, local, local, local]);
        expect(host.calls.filter(call => call.command === 'desktop_http_fetch').map(call => call.args.clientConfig))
            .toEqual([
                expect.objectContaining({ method: 'GET', certificateLease: 'native-lease' }),
                expect.objectContaining({ url: `${endpoint}/v1/auth/response`, certificateLease: 'native-lease' }),
            ]);
    } finally {
        resetRuntimeFetch();
        if (platform) Object.defineProperty(Platform, 'OS', platform);
        browser.restore();
    }
});

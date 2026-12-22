import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDesktopHostInternals, desktopHttpFrame } from '@/dev/testkit/harness/desktopHttpHost';

const origin = 'https://managed.example.test:8443';
const endpoint = `${origin}/home`;
const policy = JSON.stringify({
    schemaVersion: 4,
    organization: 'Managed Home',
    home: { url: endpoint, locked: true, clientCertificate: { reference: 'os-test-grant', locked: true } },
});

function installDesktop(organizationPolicyJson = policy) {
    let currentHandle = 'native-lease';
    const host = createDesktopHostInternals(({ command, args }) => {
        switch (command) {
            case 'desktop_home_certificate_prepare':
                return { handle: currentHandle, port: 49152, host: true };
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
            case 'desktop_http_fetch':
                return desktopHttpFrame({ status: 200, statusText: 'OK', url: (args.clientConfig as { url: string }).url,
                    headers: [], streamed: false }, 'from host');
            default:
                throw new Error(`Unexpected desktop IPC: ${command}`);
        }
    });
    vi.stubGlobal('__TAURI_INTERNALS__', host.internals);
    vi.stubGlobal('document', {});
    vi.stubGlobal('window', { __TAURI_INTERNALS__: host.internals,
        __HAPPIER_WEB_RUNTIME_CONFIG__: { organizationPolicyJson, desktopManagedHomeCertificates: true } });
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
            expect(canPickHomeCertificateForRepair({ code: 'client_certificate_required' })).toBe(false);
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

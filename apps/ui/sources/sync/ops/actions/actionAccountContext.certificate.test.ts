import { afterEach, expect, it, vi } from 'vitest';

import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { fetchAccountEncryptionCurrentness } from '@/sync/api/account/apiAccountEncryptionMode';
import type { HomeCertificateBindingResolution } from '@/sync/runtime/homeClientCertificates/types';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { captureLazyActionAccountContext } from './actionAccountContext';

const protectedUrl = 'https://action-home.example.test:8443/home';
const protectedOrigin = new URL(protectedUrl).origin;
const ordinaryUrl = 'https://action-home.example.test:9443';
const localOrigin = 'http://127.0.0.1:49161';
const prefix = '/home';
const admissionHeader = 'x-happier-home-client-certificate-admission';

vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        async prepareBinding(origin: string): Promise<HomeCertificateBindingResolution> {
            return origin === protectedOrigin ? { status: 'ready', bindingId: 'approved' } : { status: 'unbound' };
        },
        async startEndpoint() { return { handle: 'action-home-listener', port: 49161, capability: 'local-only' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));

afterEach(resetRuntimeFetch);

it('keeps the approved certificate on scoped Action Account requests and authority reads', async () => {
    const homes = await serveAccountHomes({ homes: [
        { key: 'protected', serverUrl: protectedUrl, accountId: 'protected-account', settings: { themeMode: 'dark' } },
        { key: 'ordinary', serverUrl: ordinaryUrl, accountId: 'ordinary-account', settings: { themeMode: 'light' } },
    ], route: () => undefined });
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === protectedOrigin) return new Response(null, { status: 400 });
        const headers = new Headers(init?.headers);
        if (url.origin !== localOrigin) {
            return headers.has(admissionHeader) ? new Response(null, { status: 400 }) : homes.fetch(url, init);
        }
        if (!url.pathname.startsWith(`${prefix}/`) || headers.get(admissionHeader) !== 'local-only') {
            return new Response(null, { status: 400 });
        }
        const upstream = new URL(protectedOrigin);
        upstream.pathname = url.pathname.slice(prefix.length);
        upstream.search = url.search;
        headers.delete(admissionHeader);
        return homes.fetch(upstream, { ...init, headers });
    });
    try {
        const [protectedHome, ordinaryHome] = await Promise.all([
            captureLazyActionAccountContext(homes.homes.protected!.id),
            captureLazyActionAccountContext(homes.homes.ordinary!.id),
        ]);
        try {
            const readSettings = async (home: typeof protectedHome) => {
                const response = await home.request('/v2/account/settings', undefined, { retry: 'none' });
                return { status: response.status, settings: response.ok ? (await response.json()).content : null };
            };
            const responses = await Promise.allSettled([
                readSettings(protectedHome),
                protectedHome.withAccountEncryptionReadRequest(undefined,
                    (request, signal) => fetchAccountEncryptionCurrentness(protectedHome.credentials, { request, signal })
                        .then(currentness => currentness.mode)),
                readSettings(ordinaryHome),
            ]);
            expect(responses).toEqual([
                { status: 'fulfilled', value: { status: 200, settings: { t: 'plain', v: { themeMode: 'dark' } } } },
                { status: 'fulfilled', value: 'plain' },
                { status: 'fulfilled', value: { status: 200, settings: { t: 'plain', v: { themeMode: 'light' } } } },
            ]);
        } finally {
            protectedHome.dispose();
            ordinaryHome.dispose();
        }
    } finally { await homes.dispose(); }
});

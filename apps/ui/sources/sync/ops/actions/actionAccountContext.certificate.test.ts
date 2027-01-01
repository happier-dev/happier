import { afterEach, expect, it, vi } from 'vitest';
import { MANAGED_HOSTED_SSH_PATH_V1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';

import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifact } from '@/sync/api/artifacts/apiArtifacts';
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

const native = vi.hoisted(() => ({ listening: false }));
const fs = await vi.hoisted(async () => {
    const { createExpoFileSystemFileMock } = await import('@/dev/testkit/mocks/expoFileSystem');
    return createExpoFileSystemFileMock();
});
vi.mock('expo-file-system', () => fs.module);

vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        async prepareBinding(origin: string): Promise<HomeCertificateBindingResolution> {
            return origin === protectedOrigin ? { status: 'ready', bindingId: 'approved' } : { status: 'unbound' };
        },
        async startEndpoint() {
            native.listening = true;
            return { handle: 'action-home-listener', port: 49161, capability: 'local-only' };
        },
        async stopEndpoint() { native.listening = false; },
        async isEndpointListening() { return native.listening; },
    },
}));

afterEach(resetRuntimeFetch);

function forwardCertificateRequests(homes: Awaited<ReturnType<typeof serveAccountHomes>>, route?: (url: URL) => Response | undefined) {
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === protectedOrigin) return new Response(null, { status: 400 });
        const headers = new Headers(init?.headers);
        if (url.origin !== localOrigin) {
            return headers.has(admissionHeader) ? new Response(null, { status: 400 }) : homes.fetch(url, init);
        }
        if (!native.listening || !url.pathname.startsWith(`${prefix}/`) || headers.get(admissionHeader) !== 'local-only') {
            return new Response(null, { status: 400 });
        }
        const upstream = new URL(protectedOrigin);
        upstream.pathname = url.pathname.slice(prefix.length);
        upstream.search = url.search;
        headers.delete(admissionHeader);
        return route?.(upstream) ?? homes.fetch(upstream, { ...init, headers });
    });
}

it('keeps the approved certificate on scoped Action Account requests and authority reads', async () => {
    const homes = await serveAccountHomes({ homes: [
        { key: 'protected', serverUrl: protectedUrl, accountId: 'protected-account', settings: { themeMode: 'dark' } },
        { key: 'ordinary', serverUrl: ordinaryUrl, accountId: 'ordinary-account', settings: { themeMode: 'light' } },
    ], route: () => undefined });
    forwardCertificateRequests(homes);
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

it('receives a scoped artifact upload answer before the last certificate listener closes', async () => {
    const artifactId = '00000000-0000-4000-8000-000000000001';
    const blobId = '00000000-0000-4000-8000-000000000002';
    const accountId = 'protected-account';
    const homes = await serveAccountHomes({ homes: [
        { key: 'protected', serverUrl: protectedUrl, accountId, settings: { themeMode: 'dark' } },
        { key: 'ordinary', serverUrl: ordinaryUrl, accountId: 'ordinary-account', settings: { themeMode: 'light' } },
    ], route: () => undefined });
    let issued = 0;
    forwardCertificateRequests(homes, upstream => {
        if (upstream.pathname !== ARTIFACT_UPLOAD_PATH_V1) return;
        issued++;
        return new Response(new ReadableStream<Uint8Array>({
            pull(controller) {
                if (!native.listening) {
                    controller.error(new TypeError('The upload connection closed before its answer'));
                    return;
                }
                controller.enqueue(new TextEncoder().encode(JSON.stringify({
                    id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, created: true,
                })));
                controller.close();
            },
        }, { highWaterMark: 0 }), { headers: { 'Content-Type': 'application/json' } });
    });
    try {
        const account = await captureLazyActionAccountContext(homes.homes.protected!.id);
        try {
            await expect(createArtifact(account.credentials, {
                id: artifactId, header: 'header', body: 'body', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                blob: { blobId, content: { t: 'plain', v: 'AA==' } },
            }, { request: account.request, retry: 'none' })).resolves.toMatchObject({ id: artifactId, created: true });
            expect(issued).toBe(1);
            expect(native.listening).toBe(false);
        } finally { account.dispose(); }
    } finally { await homes.dispose(); }
});

it('receives an Action admission answer that arrives in several pieces before its connection closes', async () => {
    const homes = await serveAccountHomes({ homes: [
        { key: 'protected', serverUrl: protectedUrl, accountId: 'protected-account', settings: { themeMode: 'dark' } },
        { key: 'ordinary', serverUrl: ordinaryUrl, accountId: 'ordinary-account', settings: { themeMode: 'light' } },
    ], route: () => undefined });
    const path = '/v1/actions/daemon.filesystem.browseDirectory/execution-authorization';
    const pieces = ['{"admitted":', 'true}'];
    forwardCertificateRequests(homes, upstream => {
        if (upstream.pathname !== path) return;
        let sent = 0;
        return new Response(new ReadableStream<Uint8Array>({
            pull(controller) {
                if (!native.listening) {
                    controller.error(new TypeError('The connection closed before the whole answer arrived'));
                    return;
                }
                controller.enqueue(new TextEncoder().encode(pieces[sent++]));
                if (sent === pieces.length) controller.close();
            },
        }, { highWaterMark: 0 }), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
    });
    try {
        const account = await captureLazyActionAccountContext(homes.homes.protected!.id);
        try {
            const response = await account.request(path, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
            }, { retry: 'none' });
            expect(native.listening).toBe(false);
            await expect(response.json()).resolves.toEqual({ admitted: true });
        } finally { account.dispose(); }
    } finally { await homes.dispose(); }
});

it('hands the managed enrollment stream to the requester before reading it', async () => {
    const homes = await serveAccountHomes({ homes: [
        { key: 'protected', serverUrl: protectedUrl, accountId: 'protected-account', settings: { themeMode: 'dark' } },
        { key: 'ordinary', serverUrl: ordinaryUrl, accountId: 'ordinary-account', settings: { themeMode: 'light' } },
    ], route: () => undefined });
    let handedOff = false;
    const event = '{"type":"pair"}\n';
    forwardCertificateRequests(homes, upstream => {
        if (upstream.pathname !== MANAGED_HOSTED_SSH_PATH_V1) return;
        return new Response(new ReadableStream<Uint8Array>({
            pull(controller) {
                if (!handedOff) {
                    controller.error(new Error('Managed enrollment read its reply before the requester received the stream'));
                    return;
                }
                controller.enqueue(new TextEncoder().encode(event));
                controller.close();
            },
        }, { highWaterMark: 0 }), { headers: { 'Content-Type': 'application/x-ndjson' } });
    });
    try {
        const account = await captureLazyActionAccountContext(homes.homes.protected!.id);
        try {
            const response = await account.request(MANAGED_HOSTED_SSH_PATH_V1, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
            }, { retry: 'none' });
            handedOff = true;
            expect(response.status).toBe(200);
            expect(await response.text()).toBe(event);
        } finally { account.dispose(); }
    } finally { await homes.dispose(); }
});

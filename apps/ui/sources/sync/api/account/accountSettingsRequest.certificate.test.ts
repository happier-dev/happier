import { expect, it, vi } from 'vitest';

import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { USAGE_COACH_SUPPRESSIONS_KV_KEY } from '@happier-dev/protocol/usage/coach/coachActions';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { captureActiveServerRuntimeTarget, publishActiveServerRuntimeOrigin, releaseActiveServerRuntimeOrigin } from '@/sync/domains/server/serverRuntime';
import { getStorage } from '@/sync/domains/state/storage';
import { prepareHomeClientCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCertificateBindingResolution } from '@/sync/runtime/homeClientCertificates/types';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { fetchAccountSettingsHistory } from './apiAccountSettingsHistory';
import { captureUiUsageQueryAccountContext, readUiUsageQueryBatch } from './usageQueryResource';

const origin = 'https://account-readers-certificate.test:8443';
const localOrigin = 'http://127.0.0.1:49162';
const admissionHeader = 'x-happier-home-client-certificate-admission';
const nativeBoundary = vi.hoisted(() => ({ certificateSelected: false, endpointListening: false }));

vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        async prepareBinding(address: string): Promise<HomeCertificateBindingResolution> {
            return address === origin && nativeBoundary.certificateSelected
                ? { status: 'ready', bindingId: 'approved-account-certificate' }
                : { status: 'unbound' };
        },
        async startEndpoint() {
            nativeBoundary.endpointListening = true;
            return { handle: 'account-readers-listener', port: 49162, capability: 'account-readers-admission' };
        },
        async stopEndpoint() { nativeBoundary.endpointListening = false; },
        async isEndpointListening() { return nativeBoundary.endpointListening; },
    },
}));

it('reads Account Settings History through the designated Home certificate', async () => {
    const accountId = 'account-readers';
    const snapshots = [{ version: 1, createdAt: '2026-12-21T10:00:00Z', contentKind: 'plain', byteLength: 7 }] as const;
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: origin, accountId }],
        route: request => request.path === '/v2/account/settings/history' && request.accountId === accountId
            ? Response.json({ snapshots }) : undefined,
    });
    try {
        const home = homes.homes.home!;
        const scope = { serverId: home.id, accountId };
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
        if (!credentials) throw new Error('Test Account was not admitted');
        getStorage().setState({ profileScope: scope, settingsScope: scope });
        await expect(fetchAccountSettingsHistory(credentials, { settingsScope: scope })).resolves.toEqual({ status: 'ready', snapshots });

        nativeBoundary.certificateSelected = true;
        const certificateEndpoint = await prepareHomeClientCertificateEndpoint(origin, null);
        if (!certificateEndpoint) throw new Error('Test Home did not acquire an approved certificate');
        const publication = { target: captureActiveServerRuntimeTarget(), leaseId: certificateEndpoint.endpoint.leaseId,
            runtimeOrigin: origin, carrier: 'https' as const, certificateEndpoint };
        try {
            expect(publishActiveServerRuntimeOrigin(publication)).toBe(true);
            setRuntimeFetch((input, init) => {
                const url = new URL(String(input));
                const headers = new Headers(init?.headers);
                if (url.origin !== localOrigin || headers.get(admissionHeader) !== 'account-readers-admission') {
                    return Promise.resolve(new Response(null, { status: 400 }));
                }
                headers.delete(admissionHeader);
                return homes.fetch(new URL(`${url.pathname}${url.search}`, origin), { ...init, headers });
            });

            await expect(fetchAccountSettingsHistory(credentials, { settingsScope: scope })).resolves.toEqual({ status: 'ready', snapshots });
        } finally {
            releaseActiveServerRuntimeOrigin(publication);
            await certificateEndpoint.endpoint.release();
        }
    } finally {
        nativeBoundary.certificateSelected = false;
        await homes.dispose();
    }
});

it('keeps the scoped Usage certificate endpoint listening until the currentness body is consumed', async () => {
    installDisconnectedServerSocketBoundary();
    const accountId = 'usage-currentness-reader';
    const totals = { eventCount: 0, tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } };
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: origin, accountId }], route: request => {
        if (request.path === '/v2/usage/query') {
            return Response.json({ v: 1, totals, contributions: [], sessionIds: [] });
        }
        return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method, headers: request.headers }) ?? undefined;
    } });
    const accountingSettled = createDeferred<void>();
    const finishBody = createDeferred<void>();
    let bodyStarted = false;
    let read: ReturnType<typeof readUiUsageQueryBatch> | undefined;
    try {
        const home = homes.homes.home!;
        const scope = { serverId: home.id, accountId };
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
        if (!credentials) throw new Error('Test Account was not admitted');
        getStorage().setState({ profileScope: scope, settingsScope: scope });
        const usage = captureUiUsageQueryAccountContext(credentials);
        if (!usage) throw new Error('Test Usage Account was not admitted');
        nativeBoundary.certificateSelected = true;
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== localOrigin) return homes.fetch(input, init);
            const headers = new Headers(init?.headers);
            if (headers.get(admissionHeader) !== 'account-readers-admission') return new Response(null, { status: 400 });
            headers.delete(admissionHeader);
            const response = await homes.fetch(new URL(`${url.pathname}${url.search}`, origin), { ...init, headers });
            if (url.pathname !== '/v1/account/encryption/currentness') return response;
            // Let the concurrent accounting lease drain before releasing currentness headers.
            await accountingSettled.promise;
            const body = await response.arrayBuffer();
            return new Response(new ReadableStream({
                async pull(controller) {
                    bodyStarted = true;
                    await finishBody.promise;
                    if (!nativeBoundary.endpointListening) {
                        controller.error(new Error('Certificate endpoint stopped before delivering the body'));
                        return;
                    }
                    controller.enqueue(new Uint8Array(body));
                    controller.close();
                },
            }, { highWaterMark: 0 }), { headers: response.headers, status: response.status });
        });
        const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 }, includeQuota: false,
            includeComparison: false, includeWorkEvidence: false, includeSessionEvidence: true, includeCoach: true });
        read = readUiUsageQueryBatch(usage, { queries: [query] }, undefined, undefined,
            { onAccountingSettled: () => accountingSettled.resolve() });
        void read.catch(() => {});
        await vi.waitFor(() => expect(bodyStarted).toBe(true), { timeout: 6000 });
        expect.soft(nativeBoundary.endpointListening).toBe(true);
        finishBody.resolve();
        await expect(read).resolves.toMatchObject({ results: [{ accounting: { totals } }] });
        expect(homes.httpRequests).toContainEqual(expect.objectContaining({
            path: '/v1/kv/bulk', accountId, body: { keys: [USAGE_COACH_SUPPRESSIONS_KV_KEY] },
        }));
        expect(nativeBoundary.endpointListening).toBe(false);
    } finally {
        accountingSettled.resolve();
        finishBody.resolve();
        await read?.catch(() => undefined);
        nativeBoundary.certificateSelected = false;
        await homes.dispose();
    }
});

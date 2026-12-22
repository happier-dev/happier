import { expect, it, vi } from 'vitest';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { captureActiveServerRuntimeTarget, publishActiveServerRuntimeOrigin, releaseActiveServerRuntimeOrigin } from '@/sync/domains/server/serverRuntime';
import { getStorage } from '@/sync/domains/state/storage';
import { prepareHomeClientCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCertificateBindingResolution } from '@/sync/runtime/homeClientCertificates/types';
import { createOperationAccountCurrentnessSource } from '@/sync/runtime/orchestration/serverScopedRpc/fetchSessionByIdWithServerScope';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { fetchAccountSettingsHistory } from './apiAccountSettingsHistory';
import { captureUiUsageQueryAccountContext } from './usageQueryResource';

const origin = 'https://account-readers-certificate.test:8443';
const localOrigin = 'http://127.0.0.1:49162';
const admissionHeader = 'x-happier-home-client-certificate-admission';
const nativeBoundary = vi.hoisted(() => ({ certificateSelected: false }));

vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        async prepareBinding(address: string): Promise<HomeCertificateBindingResolution> {
            return address === origin && nativeBoundary.certificateSelected
                ? { status: 'ready', bindingId: 'approved-account-certificate' }
                : { status: 'unbound' };
        },
        async startEndpoint() { return { handle: 'account-readers-listener', port: 49162, capability: 'account-readers-admission' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));

it('reads Account Settings History and Usage currentness through the designated Home certificate', async () => {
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

            const usage = captureUiUsageQueryAccountContext(credentials);
            if (!usage) throw new Error('Test Usage Account was not admitted');
            const currentness = createOperationAccountCurrentnessSource({ credentials: usage.credentials,
                request: usage.request, serverId: usage.accountLifetime.scope.serverId });
            try {
                const outcomes = await Promise.allSettled([
                    fetchAccountSettingsHistory(credentials, { settingsScope: scope }),
                    currentness.read().then(identity => identity.mode),
                ]);
                expect(outcomes).toEqual([
                    { status: 'fulfilled', value: { status: 'ready', snapshots } },
                    { status: 'fulfilled', value: 'plain' },
                ]);
            } finally { currentness.dispose(); }
        } finally {
            releaseActiveServerRuntimeOrigin(publication);
            await certificateEndpoint.endpoint.release();
        }
    } finally {
        nativeBoundary.certificateSelected = false;
        await homes.dispose();
    }
});

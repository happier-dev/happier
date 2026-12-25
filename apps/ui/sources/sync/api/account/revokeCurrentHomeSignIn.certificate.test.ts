import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { expect, it, vi } from 'vitest';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import type { HomeCertificateBindingResolution } from '@/sync/runtime/homeClientCertificates/types';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { revokeCurrentHomeSignIn } from './revokeCurrentHomeSignIn';

const origin = 'https://sign-out-home.test:8443';
const endpoint = 'http://127.0.0.1:49162';
const admissionHeader = 'x-happier-home-client-certificate-admission';
const nativeBoundary = vi.hoisted(() => ({ certificateSelected: false }));

vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        async prepareBinding(address: string): Promise<HomeCertificateBindingResolution> {
            return address === origin && nativeBoundary.certificateSelected
                ? { status: 'ready', bindingId: 'approved-sign-out-certificate' }
                : { status: 'unbound' };
        },
        async startEndpoint() { return { handle: 'sign-out-listener', port: 49162, capability: 'sign-out-admission' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));

it.each([true, false])('confirms the current Home sign-out with a certificate binding of %s', async (certificateSelected) => {
    const accountId = 'sign-out-account';
    const homes = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl: origin, accountId }],
        route: request => request.path === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1
            && request.method === 'POST'
            && request.accountId === accountId
            ? Response.json({ status: 'signed_out' }) : undefined,
    });
    try {
        const home = homes.homes.home!;
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
        if (!credentials) throw new Error('Test Account was not admitted');

        nativeBoundary.certificateSelected = certificateSelected;
        setRuntimeFetch((input, init) => {
            const url = new URL(String(input));
            if (url.pathname !== ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1) return homes.fetch(input, init);
            if (!certificateSelected && url.origin === origin) return homes.fetch(input, init);

            const headers = new Headers(init?.headers);
            if (url.origin !== endpoint || headers.get(admissionHeader) !== 'sign-out-admission') {
                return Promise.resolve(new Response(null, { status: 400 }));
            }
            headers.delete(admissionHeader);
            return homes.fetch(new URL(`${url.pathname}${url.search}`, origin), { ...init, headers });
        });

        await expect(revokeCurrentHomeSignIn({
            serverId: home.id,
            profile: { serverUrl: home.serverUrl },
            credentials,
            unregisterPushTokens: async () => {},
        })).resolves.toBe(true);
    } finally {
        nativeBoundary.certificateSelected = false;
        await homes.dispose();
    }
});

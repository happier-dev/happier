import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANSWERS, createAddressTakeoverHarness, credentials, HOME } from '@/dev/testkit/harness/addressTakeoverHarness';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const takeover = await createAddressTakeoverHarness();
const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');

describe('features of a saved Home that is not in focus', () => {
    beforeEach(takeover.prepare);
    afterEach(takeover.dispose);

    it.each(ANSWERS)('sends the sign-in to a plain-HTTP address only once it answers as that Home (%s answers)', async (answers) => {
        const { machine } = await takeover.saveHome(answers);
        const snapshot = await getServerFeaturesSnapshot({ serverId: HOME, force: true });
        if (answers === 'the Home') {
            expect(snapshot.status).toBe('ready');
            expect(machine.signedPaths()).toContain('/v1/features/authenticated');
            return;
        }
        expect(machine.signedPaths()).toEqual([]);
        expect(snapshot).toEqual({ status: 'error', reason: 'network' });
        // It was asked who it is, so the empty list above is not an unanswered address.
        expect(machine.received.length).toBeGreaterThan(0);
    });

    it('still reads an HTTPS Home saved without a descriptor', async () => {
        const serverUrl = 'https://alice-home.example.test';
        await takeover.saveHome('the Home');
        const identity = 'srv_alice_https_home';
        await adoptHomeProfile({ source: 'url',
            descriptor: { serverUrl, canonicalServerUrl: serverUrl, homeServerIdentityId: identity } });
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: identity }, credentials);
        const requests: Array<{ path: string; signed: boolean }> = [];
        // No local TLS server: the network edge answers for this one HTTPS origin.
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== serverUrl) throw new TypeError('Failed to fetch');
            requests.push({ path: url.pathname, signed: new Headers(init?.headers).has('Authorization') });
            return Response.json(url.pathname.startsWith('/v1/features')
                ? createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: identity } } })
                : { ok: true });
        });
        expect((await getServerFeaturesSnapshot({ serverId: identity, force: true })).status).toBe('ready');
        expect(requests).toContainEqual({ path: '/v1/features/authenticated', signed: true });
        // Certificate trust model unchanged: no extra public identity read.
        expect(requests.filter((request) => request.path === '/v1/features')).toEqual([]);
    });
});

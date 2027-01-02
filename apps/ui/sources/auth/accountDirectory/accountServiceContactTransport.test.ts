import { afterEach, describe, expect, it } from 'vitest';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createServedHomeAccountToken } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { createAccountDirectoryClient } from '@/sync/api/accountDirectory/accountDirectoryClient';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

const endpoint = 'http://localhost:3005';
const privateAddress = 'http://192.168.1.5:3005';
const serverIdentityId = 'srv_directory_loopback';
const target = { endpoint, serverIdentityId };
const token = createServedHomeAccountToken('directory-account');
const emptyDirectory = { v: 1, homes: [], preferredHomeServerIdentityId: null };

afterEach(async () => {
    resetRuntimeFetch();
    await TokenStorage.accountDirectoryAuthCredentials.remove(target);
});

async function storeDirectorySignIn(route: 'iroh' | 'private-address' | 'link') {
    const profile: ServerProfile = {
        id: 'directory-home', name: 'Directory Home', serverUrl: endpoint, canonicalServerUrl: endpoint,
        serverIdentityId, createdAt: 1, updatedAt: 1, lastUsedAt: 0,
        source: route === 'link' ? 'url' : 'manual',
        descriptorProvenance: route === 'link' ? 'advisory-only' : undefined,
        homeConnectionDescriptor: {
            v: 1, homeServerIdentityId: serverIdentityId, canonicalServerUrl: endpoint, revision: 1,
            endpoints: route === 'link' ? [{ kind: 'https', url: 'https://link-address.test' }]
                : [{ kind: 'iroh', endpointId: 'c'.repeat(64) }],
        },
        ...(route === 'private-address' ? { addressSelection: {
            serverIdentityId, canonicalServerUrl: endpoint,
            enteredUrl: privateAddress, selectedBy: 'person' as const, useCanonical: false,
        } } : {}),
    };
    await seedPersistedHomeProfilesForTests({ profiles: [profile], activeServerId: profile.id });
    await TokenStorage.accountDirectoryAuthCredentials.set(target, { token });
    const requests: { url: string; authorization: string | null }[] = [];
    setRuntimeFetch(async (url, init) => {
        const request = new URL(String(url));
        requests.push({ url: request.href, authorization: new Headers(init?.headers).get('authorization') });
        if (request.pathname === '/v1/features') {
            return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
        }
        return Response.json(emptyDirectory);
    });
    return requests;
}

describe('Account Service contact without a prepared transport', () => {
    it('refuses the main loopback address of a remote Iroh Home before issuing a stored sign-in', async () => {
        const requests = await storeDirectorySignIn('iroh');
        await expect(createAccountDirectoryClient(target).listHomes())
            .rejects.toMatchObject({ name: 'ServerScopedTransportUnavailableError' });
        expect(requests).toEqual([]);
    });

    it.each([
        ['private-address', privateAddress],
        ['link', endpoint],
    ] as const)('uses the admitted address for a stored sign-in with a %s profile', async (route, address) => {
        const requests = await storeDirectorySignIn(route);
        await expect(createAccountDirectoryClient(target).listHomes()).resolves.toEqual(emptyDirectory);
        expect(requests.every(request => new URL(request.url).origin === address)).toBe(true);
        expect(requests.filter(request => request.authorization)).toEqual([{
            url: address + '/v1/account-directory/homes',
            authorization: 'Bearer ' + token,
        }]);
    });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import * as profiles from '@/sync/domains/server/serverProfiles';
import { resetServerReachabilitySupervisors } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return await createReactNativeWebMock();
});

import { requestLocalServicePublicPreviewAdmission } from './admission';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('people_share_cold_open');

const origin = 'https://shared-home.example.test';
const descriptor: HomeConnectionDescriptorV1 = {
    v: 1,
    homeServerIdentityId: 'srv_shared_home',
    canonicalServerUrl: origin,
    revision: 1,
    endpoints: [{ kind: 'https', url: origin }],
};
const admissionUrl = 'https://p-1.preview.example.test/v1/local-services/public/p-1?publicToken=x';

describe('opening a people share link in a fresh tab', () => {
    let restoreStorage: () => void;
    let restoreLocks: () => void;

    beforeEach(() => {
        restoreStorage = installLocalStorageMock().restore;
        restoreLocks = installWebLockManagerMock().restore;
    });

    afterEach(async () => {
        await resetServerReachabilitySupervisors();
        resetRuntimeFetch();
        restoreLocks();
        restoreStorage();
    });

    it('is admitted before the app has published its connection to the Home', async () => {
        const requests: string[] = [];
        setRuntimeFetch(async (input, init) => {
            const { pathname } = new URL(String(input));
            requests.push(`${init?.method ?? 'GET'} ${pathname}`);
            const body = pathname === '/v1/features'
                ? { features: {}, capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } } }
                : pathname.startsWith('/v1/local-services/public-admission/') ? { protocolVersion: 1, admissionUrl, expiresAt: 5 } : {};
            return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        });
        const home = await profiles.adoptHomeProfile({ descriptor, source: 'manual', descriptorAuthority: 'current_connection_observation' });
        await profiles.setActiveServerId(home.id, { scope: 'device' });
        expect(await TokenStorage.setCredentialsForServerUrl(origin, { serverId: home.id }, { token: createAccountTokenForTests('viewer-b') })).toBe(true);

        await expect(requestLocalServicePublicPreviewAdmission('p-1')).resolves.toEqual({ kind: 'admitted', admissionUrl });
        expect(requests.filter((request) => request.startsWith('POST'))).toEqual(['POST /v1/local-services/public-admission/p-1']);
    });
});

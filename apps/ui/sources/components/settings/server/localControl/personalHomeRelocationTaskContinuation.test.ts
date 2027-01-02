import { describe, expect, it } from 'vitest';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';

installTokenStorageWebPlatformMocks();

describe('relocation descriptor publication', () => {
    it.each([
        { service: 'Iroh loopback', signedIn: false },
        { service: 'unreachable', signedIn: true },
        { service: 'unreachable', signedIn: false },
        { service: 'different identity', signedIn: true },
        { service: 'different identity', signedIn: false },
    ] as const)('uses the saved sign-in when the service is $service (signed in: $signedIn)', async ({ service, signedIn }) => {
        const storage = installLocalStorageMock();
        const fixture = createDirectoryHttpFixture();
        const restoreFetch = pushRuntimeFetchOverlay(() => async () => {
            if (service === 'unreachable') throw new TypeError('Account Service unreachable');
            const features = fixture.service.snapshot.features;
            return Response.json({ ...features, capabilities: {
                ...features.capabilities, serverIdentity: { serverIdentityId: 'srv_other_service' },
            } });
        });
        const profiles = await import('@/sync/domains/server/serverProfiles');
        profiles.resetServerProfilesRuntimeForTests();
        try {
            const { accountDirectoryCredentialStorage } = await import('@/auth/accountDirectory/accountDirectoryCredentialStorage');
            const { HOME_IDENTITY_MISMATCH_AUTH_CODE } = await import('@/auth/flows/authenticationFailure');
            const { createPersonalHomeRelocationTaskContinuation } = await import('./personalHomeRelocationTaskContinuation');
            const profile = await profiles.adoptHomeProfile({
                descriptor: fixture.home.connectionDescriptor, source: 'manual',
            });
            const target = { endpoint: service === 'Iroh loopback' ? 'http://localhost:3005' : fixture.service.endpointUrl,
                serverIdentityId: fixture.service.serverIdentityId };
            if (service === 'Iroh loopback') await profiles.adoptHomeProfile({
                source: 'manual', descriptor: { v: 1, revision: 1, homeServerIdentityId: target.serverIdentityId,
                    canonicalServerUrl: target.endpoint, endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }] },
            });
            await profiles.setAccountServiceEndpoint({ url: target.endpoint, serverIdentityId: target.serverIdentityId, source: 'user' });
            if (signedIn) {
                expect(await accountDirectoryCredentialStorage.set(target, { token: fixture.directoryToken })).toBe(true);
            }

            const continuation = createPersonalHomeRelocationTaskContinuation({ operationId: 'move-1', profile });
            if (signedIn) {
                await expect(continuation).rejects.toMatchObject({
                    code: service === 'unreachable' ? 'transport_unavailable' : HOME_IDENTITY_MISMATCH_AUTH_CODE,
                });
            } else {
                const respond = await continuation;
                const descriptor = { ...fixture.home.connectionDescriptor, revision: 2,
                    endpoints: [{ kind: 'https' as const, url: 'https://relocated.example.test' }] };
                await expect(respond({ kind: 'personal_home.publish_relocation_descriptor.v1', message: '',
                    data: { operationId: 'move-1', homeServerIdentityId: fixture.home.homeServerIdentityId, connectionDescriptor: descriptor },
                })).resolves.toEqual({ descriptor });
                expect(profiles.getServerProfileById(profile.id)?.homeConnectionDescriptor).toEqual(descriptor);
            }
        } finally {
            restoreFetch();
            storage.restore();
            profiles.resetServerProfilesRuntimeForTests();
        }
    });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { homeProfileForTests, installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { profileDefaults, type Profile } from '@/sync/domains/profiles/profile';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('profile_credential_renewal');

const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
const { resetHttpConditionalCacheForTests } = await import('@/sync/api/httpConditionalCache');
const { fetchAndApplyProfile } = await import('./syncAccount');

afterEach(resetHttpConditionalCacheForTests);

describe('Profile admitted during credential bootstrap', () => {
    it.each([
        { change: 'renews the current sign-in', renew: true, replace: false },
        { change: 'replaces the sign-in', renew: false, replace: true },
        { change: 'replaces the sign-in after renewal', renew: true, replace: true },
    ])('settles an admitted Profile read when the Home $change', async ({ renew, replace }) => {
        const serverId = `srv_profile_home_${renew}_${replace}`;
        const serverUrl = 'https://profile-home.example.test';
        const browser = await installBrowserRuntimeForTests({ url: 'https://profile-app.example.test' });
        const accountId = 'profile-account';
        const signInId = 'first-sign-in';
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true, signInId }) };
        const renewed = {
            token: createAccountTokenForTests(accountId, {
                currentAccount: true, signInId,
                expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 60,
            }),
            refreshCredential: `hpr1.${signInId}.${'A'.repeat(43)}`,
        };
        const profile = { ...profileDefaults, id: accountId, name: 'Verified Profile', timestamp: 42 };
        const applyProfile = vi.fn<(profile: Profile) => void>();
        const fetching = createDeferred<void>();
        const response = createDeferred<Response>();
        let pending: Promise<void> | undefined;

        try {
            await seedPersistedHomeProfilesForTests({
                profiles: [homeProfileForTests(serverId, serverUrl, { serverIdentityId: serverId })],
                activeServerId: serverId,
                browserStorage: browser.storage,
            });
            expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, credentials)).toBe(true);
            const request = async (path: string, init?: RequestInit): Promise<Response> => {
                expect(path).toBe('/v1/account/profile?includeRepairCandidates=1');
                expect(new Headers(init?.headers).get('authorization') === `Bearer ${credentials.token}`).toBe(true);
                fetching.resolve();
                return await response.promise;
            };
            pending = fetchAndApplyProfile({
                credentials, accountId, serverId, endpointUrl: serverUrl, request, applyProfile,
                includeRepairCandidates: true,
            });
            await Promise.race([fetching.promise, pending]);

            if (renew) {
                await expect(refreshStoredCredentialsForServer({
                    serverUrl, serverId, credentials, bootstrap: true,
                    request: async (path, init) => {
                        expect(path).toBe(ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1);
                        expect(new Headers(init.headers).get('authorization') === `Bearer ${credentials.token}`).toBe(true);
                        return Response.json(renewed);
                    },
                })).resolves.toEqual(renewed);
                expect((await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId }))?.token === renewed.token).toBe(true);
            }
            if (replace) {
                const replacement = { token: createAccountTokenForTests(accountId, { currentAccount: true, signInId: 'second-sign-in' }) };
                expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, replacement)).toBe(true);
                expect((await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId }))?.token === replacement.token).toBe(true);
            }
            response.resolve(Response.json(profile, { headers: { etag: '"profile-42"' } }));
            await pending;

            expect(applyProfile.mock.calls.map(([applied]) => applied.name)).toEqual(replace ? [] : [profile.name]);
        } finally {
            response.resolve(new Response(null, { status: 500 }));
            await pending?.catch(() => undefined);
            browser.restore();
        }
    });
});

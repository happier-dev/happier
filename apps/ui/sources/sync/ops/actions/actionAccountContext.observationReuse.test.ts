import { afterEach, describe, expect, it, vi } from 'vitest';

import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { encodeBase64 } from '@/encryption/base64';
import {
    createPlainAccountEncryptionCurrentnessFixture,
    createPlainAccountEncryptionCurrentnessHttpResponse,
} from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';
import { upsertServerProfileOnly } from '@/sync/domains/server/serverRuntime';
import {
    readAccountEncryptionObservationBinding,
    type AccountEncryptionObservationBinding,
} from '@/sync/http/accountEncryptionObservationBinding';
import { fetchAccountEncryptionIdentity, invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { admitHomeCredential } from '@/sync/runtime/orchestration/homeAccountChange';
import { resetAccountSettingsRawSnapshotsForTests, retainAccountSettingsRawSnapshot } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { captureLazyActionAccountContext } from './actionAccountContext';

const { runtimeFetchMock, getObservationBindingMock } = vi.hoisted(() => ({
    runtimeFetchMock: vi.fn(),
    getObservationBindingMock: vi.fn<
        (credentials: AuthCredentials, serverId?: string) => AccountEncryptionObservationBinding | null
    >(() => null),
}));

vi.mock('@/utils/system/runtimeFetch', () => ({
    runtimeFetch: (...args: unknown[]) => runtimeFetchMock(...args),
    runtimeFetchManualResponse: (...args: unknown[]) => runtimeFetchMock(...args),
}));
vi.mock('@/sync/sync', () => ({
    sync: {
        getAccountEncryptionObservationBinding: (credentials: AuthCredentials, serverId?: string) =>
            getObservationBindingMock(credentials, serverId),
    },
}));
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

afterEach(() => {
    runtimeFetchMock.mockReset();
    getObservationBindingMock.mockReset();
    getObservationBindingMock.mockReturnValue(null);
    invalidateAccountEncryptionModeCache();
    resetAccountSettingsRawSnapshotsForTests();
    vi.restoreAllMocks();
});

const makeToken = (accountId: string) =>
    `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: accountId })), 'base64url')}.signature`;

function createLiveSocketObservation(params: Readonly<{
    credentials: AuthCredentials;
    serverId: string;
    endpointUrl: string;
    runtimeOrigin?: string;
    homeCarrierEndpointId?: string | null;
}>): Readonly<{ binding: AccountEncryptionObservationBinding; readCount: () => number; withdraw: () => void }> {
    let current = true;
    let reads = 0;
    const witness = createPlainAccountEncryptionCurrentnessFixture();
    const identity = projectAccountEncryptionIdentity(witness);
    const binding: AccountEncryptionObservationBinding = {
        credentials: params.credentials,
        credentialScopeKey: resolveAuthCredentialsScopeKey(params.credentials),
        serverId: params.serverId,
        endpointUrl: params.endpointUrl,
        runtimeOrigin: params.runtimeOrigin ?? params.endpointUrl,
        homeCarrierEndpointId: params.homeCarrierEndpointId ?? null,
        isCurrent: () => current,
        read: async () => {
            reads += 1;
            return identity;
        },
        readWitness: async () => witness,
        peek: () => (current ? identity : null),
    };
    return {
        binding,
        readCount: () => reads,
        withdraw: () => {
            current = false;
        },
    };
}

describe('captureLazyActionAccountContext live socket observation reuse', () => {
    it('borrows the already-admitted live HTTPS socket observation on the first identity read (0 HTTP currentness GETs)', async () => {
        const serverUrl = 'https://action-obs-reuse.test';
        const profile = await upsertServerProfileOnly({ serverUrl });
        const credentials: AuthCredentials = { token: makeToken('acct-action-obs-reuse') };
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(credentials);

        let httpCurrentnessGets = 0;
        runtimeFetchMock.mockImplementation(async (input: unknown) => {
            const url = new URL(String(input));
            const currentness = createPlainAccountEncryptionCurrentnessHttpResponse(url.pathname);
            if (currentness) {
                httpCurrentnessGets += 1;
                return currentness;
            }
            return Response.json({ features: {}, capabilities: {} });
        });

        const liveObs = createLiveSocketObservation({ credentials, serverId: profile.id, endpointUrl: serverUrl });
        getObservationBindingMock.mockReturnValue(liveObs.binding);

        const context = await captureLazyActionAccountContext(profile.id);
        try {
            // Multiple disclosure reads (modeling New Session / Session Info / Workflows) before any
            // HTTP request has run on context.request must all borrow the live socket observation.
            for (let i = 0; i < 5; i += 1) {
                const identity = await fetchAccountEncryptionIdentity(context.credentials, {
                    request: context.request,
                    usage: 'identity',
                });
                expect(identity.mode).toBe('plain');
            }
            expect(httpCurrentnessGets).toBe(0);
            expect(liveObs.readCount()).toBe(5);
        } finally {
            context.dispose();
        }
    });

    it('reuses the verified Account Settings document until the live observation is withdrawn', async () => {
        const serverUrl = 'https://action-settings-reuse.test';
        const profile = await upsertServerProfileOnly({ serverUrl });
        const accountId = 'acct-action-settings-reuse';
        const credentials: AuthCredentials = { token: makeToken(accountId) };
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(credentials);
        const live = createLiveSocketObservation({ credentials, serverId: profile.id, endpointUrl: serverUrl });
        getObservationBindingMock.mockReturnValue(live.binding);

        let settingsReads = 0;
        runtimeFetchMock.mockImplementation(async (input: unknown) => {
            const { pathname } = new URL(String(input));
            if (pathname === '/v2/account/settings') {
                settingsReads += 1;
                return Response.json({ content: { t: 'plain', v: { source: 'after gap' } }, version: 6 });
            }
            return createPlainAccountEncryptionCurrentnessHttpResponse(pathname)
                ?? Response.json({ features: {}, capabilities: {} });
        });
        retainAccountSettingsRawSnapshot({ serverId: profile.id, accountId }, 5, { source: 'live' });

        const context = await captureLazyActionAccountContext(profile.id);
        try {
            expect.soft(await context.readRawSettingsSnapshot()).toEqual({ raw: { source: 'live' }, version: 5 });
            expect.soft(settingsReads).toBe(0);
            live.withdraw();
            expect(await context.readRawSettingsSnapshot()).toEqual({ raw: { source: 'after gap' }, version: 6 });
            expect(settingsReads).toBe(1);
        } finally {
            context.dispose();
        }
    });

    it('withdraws observation lending immediately when the Account departs or the socket withdraws', async () => {
        const serverUrl = 'https://action-obs-retire.test';
        const profile = await upsertServerProfileOnly({ serverUrl });
        const credentials: AuthCredentials = { token: makeToken('acct-action-obs-retire') };
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(credentials);

        const liveObs = createLiveSocketObservation({ credentials, serverId: profile.id, endpointUrl: serverUrl });
        getObservationBindingMock.mockReturnValue(liveObs.binding);

        const context = await captureLazyActionAccountContext(profile.id);
        try {
            expect(readAccountEncryptionObservationBinding(context.request, context.credentials)).not.toBeNull();
            // Socket disconnect withdraws lending immediately.
            liveObs.withdraw();
            expect(readAccountEncryptionObservationBinding(context.request, context.credentials)).toBeNull();

            // Reconnect restores lending for the same admitted Account.
            const reconnected = createLiveSocketObservation({ credentials, serverId: profile.id, endpointUrl: serverUrl });
            getObservationBindingMock.mockReturnValue(reconnected.binding);
            expect(readAccountEncryptionObservationBinding(context.request, context.credentials)).not.toBeNull();

            // Account departure retires the context and withdraws lending immediately.
            admitHomeCredential(profile.id, { token: makeToken('acct-action-obs-replacement') });
            expect(readAccountEncryptionObservationBinding(context.request, context.credentials)).toBeNull();
        } finally {
            context.dispose();
        }
    });

    it('refuses to pre-lend a socket observation from a relay carrier', async () => {
        const serverUrl = 'https://action-obs-carrier.test';
        const profile = await upsertServerProfileOnly({ serverUrl });
        const credentials: AuthCredentials = { token: makeToken('acct-action-obs-carrier') };
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(credentials);

        const relayObs = createLiveSocketObservation({
            credentials,
            serverId: profile.id,
            endpointUrl: serverUrl,
            homeCarrierEndpointId: 'iroh-relay-endpoint-1',
        });
        getObservationBindingMock.mockReturnValue(relayObs.binding);

        const context = await captureLazyActionAccountContext(profile.id);
        try {
            expect(readAccountEncryptionObservationBinding(context.request, context.credentials)).toBeNull();
        } finally {
            context.dispose();
        }
    });

    it.each([
        { name: 'a relay carrier', homeCarrierEndpointId: 'iroh-relay-endpoint-1' },
        { name: 'a different HTTPS runtime origin', runtimeOrigin: 'https://other-action-observation.test' },
    ])('withdraws direct observation lending after reconnecting via $name', async ({ name, ...route }) => {
        const serverUrl = 'https://action-obs-reconnect.test';
        const profile = await upsertServerProfileOnly({ serverUrl });
        const credentials: AuthCredentials = { token: makeToken(`acct-action-obs-${name}`) };
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(credentials);

        const initial = createLiveSocketObservation({ credentials, serverId: profile.id, endpointUrl: serverUrl });
        getObservationBindingMock.mockReturnValue(initial.binding);
        const context = await captureLazyActionAccountContext(profile.id);
        try {
            expect(Boolean(readAccountEncryptionObservationBinding(context.request, context.credentials))).toBe(true);

            initial.withdraw();
            const replacement = createLiveSocketObservation({ credentials, serverId: profile.id, endpointUrl: serverUrl, ...route });
            getObservationBindingMock.mockReturnValue(replacement.binding);
            expect(Boolean(readAccountEncryptionObservationBinding(context.request, context.credentials))).toBe(false);
        } finally {
            context.dispose();
        }
    });
});

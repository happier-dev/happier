import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import tweetnacl from 'tweetnacl';
import {
    AccountPqEnrollmentMutationRequestV1Schema,
    createFirstAccountPqEnrollmentFromRecoverySecretV1,
    verifyAccountPqEnrollmentV1,
    verifyAccountSigningKeyEnrollmentV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { REQUEST_ORIGIN_HEADER, readRequestOrigin } from '@happier-dev/protocol/telemetryRequestOrigin';

import { holdLaunchCurtain } from '@/boot/launchCurtain';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';

const control = vi.hoisted(() => ({ enabled: true }));
const diagnostics = vi.hoisted(() => {
    vi.stubEnv('EXPO_PUBLIC_SENTRY_DSN', 'https://test@sentry.example.test/1');
    return { captureException: vi.fn() };
});
vi.mock('@sentry/react-native', () => ({
    init: () => undefined,
    close: async () => true,
    setTag: () => undefined,
    setContext: () => undefined,
    captureException: diagnostics.captureException,
}));
installDisconnectedServerSocketBoundary();

beforeAll(async () => { await import('@/sync/syncEngine'); }, 180_000);
afterAll(async () => {
    const { resetCrashReportsOnLogout } = await import('@/utils/system/sentry');
    resetCrashReportsOnLogout();
    vi.unstubAllEnvs();
});

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); dispose = undefined; });

it.each(['predecessor', 'already enrolled', 'key-free bootstrap', 'incomplete enrollment', 'held', 'retry after a failed enrollment', 'reconnect after a failed enrollment', 'plain'] as const)(
    'restores a stored recovery credential at app start (%s)',
    async (accountState) => {
        control.enabled = accountState !== 'held';
        const accountId = 'restored-account';
        const homeId = 'srv_restored_account';
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const key = new Uint8Array(32).fill(13);
        const facts = {
            homeId, accountId, ed25519Pk: encodeBase64(tweetnacl.sign.keyPair.fromSeed(key).publicKey, 'base64url'),
            predecessorInstallations: [],
        };
        const signedXWingRecipient = accountState === 'already enrolled' || accountState === 'key-free bootstrap'
            ? await createFirstAccountPqEnrollmentFromRecoverySecretV1({
                homeId, accountId, recoverySecret: key, randomBytes: tweetnacl.randomBytes,
            })
            : undefined;
        const plain = accountState === 'plain';
        const operations: string[] = [];
        const verification: boolean[] = [];
        let recipientConfirmations = 0;
        const reconnect = accountState === 'reconnect after a failed enrollment';
        let rejectEnrollment = reconnect || accountState === 'retry after a failed enrollment';
        const sockets: Socket[] = [];
        let authenticatedFeaturesRead = false;
        diagnostics.captureException.mockClear();
        const serverUrl = `https://pqc-restore-${accountState.replaceAll(' ', '-')}.example.test`;
        const release = holdLaunchCurtain();
        try {
            const restored = await restoreServerAccountForTest({
                serverUrl,
                serverIdentityId: homeId, retainFailedColdRestore: true,
                ...(reconnect ? { configureSocket: (socket: Socket) => { sockets.push(socket); } } : {}),
                credentials: { token, secret: encodeBase64(key, 'base64url'), ...(plain ? { custody: 'historical' as const } : {}) },
                ...(rejectEnrollment ? { prepareHome: async (home) => {
                    // This device has acknowledged Account Settings, with the default privacy choice.
                    const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
                    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
                    saveAccountSettings({ serverId: home.id, accountId }, settingsDefaults, 0);
                } } : {}),
                request: async (input, init) => {
                    const route = new URL(String(input)).pathname;
                    if (route === '/v1/features' || route === '/v1/features/authenticated') {
                        if (route === '/v1/features/authenticated') authenticatedFeaturesRead = true;
                        return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
                    }
                    if (route === '/v1/account/settings') return Response.json({ settings: null, settingsVersion: 0 });
                    if (route === '/v1/account/encryption/currentness') {
                        const origin = readRequestOrigin(new Headers(init?.headers).get(REQUEST_ORIGIN_HEADER));
                        const confirmRecipient = origin?.owner === 'account-encryption' && origin.purpose === 'fresh-authority';
                        if (confirmRecipient) recipientConfirmations += 1;
                        if (plain) return Response.json({ ...createPlainAccountEncryptionCurrentnessFixture(), signingKeyEnrollmentRequired: true });
                        return Response.json({
                            ...createLegacyAccountEncryptionCurrentnessFixture({ secret: key }),
                            ...(signedXWingRecipient ? { pqEnrollmentAvailable: true } : {}),
                            ...(signedXWingRecipient && (accountState !== 'key-free bootstrap' || confirmRecipient)
                                ? { signedXWingRecipient } : {}),
                            ...(accountState === 'incomplete enrollment' ? { pqEnrollmentAvailable: true } : {}),
                        });
                    }
                    if (route === '/v1/account/encryption' && init?.method === 'PATCH') {
                        const body = AccountPqEnrollmentMutationRequestV1Schema.parse(JSON.parse(String(init.body)));
                        operations.push(body.operation);
                        if (body.operation === 'prepare_pq_enrollment') return Response.json({ status: 'ready', ...facts });
                        if (body.operation === 'enroll_signing_key') {
                            verification.push(await verifyAccountSigningKeyEnrollmentV1(body, facts));
                            return Response.json({ status: 'signing_key_enrolled', mlDsa65Pk: body.mlDsa65Pk });
                        }
                        if (rejectEnrollment) return Response.json({ error: 'unavailable' }, { status: 503 });
                        const enrollment = {
                            binding: { v: 1, ...facts, mlDsa65Pk: body.mlDsa65Pk, xWingDraft11Pk: body.xWingDraft11Pk },
                            incumbentSignature: body.incumbentSignature,
                            possessionSignature: body.possessionSignature,
                        };
                        verification.push(Boolean(await verifyAccountPqEnrollmentV1(enrollment, facts)));
                        return Response.json({ status: 'enrolled', enrollment });
                    }
                    return createEmptyAccountBootstrapHttpResponse(route, init);
                },
            });
            dispose = restored.dispose;
            await vi.waitFor(() => expect(authenticatedFeaturesRead).toBe(true), { timeout: 5000 });
            expect(operations).toEqual([]);
        } finally {
            release();
        }

        if (rejectEnrollment) {
            await vi.waitFor(() => expect(operations).toEqual(['prepare_pq_enrollment', 'enroll_pq']), { timeout: 5000 });
            await vi.waitFor(() => expect(diagnostics.captureException).toHaveBeenCalledWith(
                expect.objectContaining({ message: 'Account post-quantum enrollment failed' }),
                { tags: { operation: 'account_pq_enrollment', failure_code: 'account_pq_enrollment_failed' } },
            ), { timeout: 5000 });
            expect(verification).toEqual([]);

            if (reconnect) {
                const socket = sockets.findLast(socket => socket.auth && 'clientPurpose' in socket.auth
                    && socket.auth.clientPurpose === 'sync' && socket.listeners('connect').length > 0);
                if (!socket) throw new Error('Expected the Account sync socket');
                socket.connected = true;
                for (const listener of socket.listeners('connect')) listener();
                socket.connected = false;
                for (const listener of socket.listeners('disconnect')) listener('transport close');
                rejectEnrollment = false;
                socket.connected = true;
                for (const listener of socket.listeners('connect')) listener();
            } else {
                const { TokenStorage } = await import('@/auth/storage/tokenStorage');
                const { disconnectActiveServerConnection, restoreConnectionToActiveServer } =
                    await import('@/sync/runtime/orchestration/connectionManager');
                await disconnectActiveServerConnection();
                expect(operations).toEqual(['prepare_pq_enrollment', 'enroll_pq']);
                rejectEnrollment = false;
                const saved = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: homeId });
                if (!saved) throw new Error('Stored Account credentials are required for an app restart');
                await restoreConnectionToActiveServer(saved);
            }
            await vi.waitFor(() => expect(verification).toEqual([true]), { timeout: 5000 });
            expect(operations).toEqual(['prepare_pq_enrollment', 'enroll_pq', 'prepare_pq_enrollment', 'enroll_pq']);
        } else if (plain) {
            await vi.waitFor(() => expect(verification).toEqual([true]), { timeout: 5000 });
            // One request for the signing key alone, and nothing on screen reports it.
            expect(operations).toEqual(['enroll_signing_key']);
            const { readAccountPqSelfEnrollment } = await import('@/auth/flows/accountPqSelfEnrollment');
            expect(readAccountPqSelfEnrollment({ serverId: homeId, accountId })).toBeNull();
        } else if (accountState === 'predecessor' || accountState === 'incomplete enrollment') {
            await vi.waitFor(() => expect(verification).toEqual([true]), { timeout: 5000 });
            expect(operations).toEqual(['prepare_pq_enrollment', 'enroll_pq']);
        } else if (accountState === 'key-free bootstrap') {
            await vi.waitFor(() => expect(recipientConfirmations).toBe(1), { timeout: 5000 });
            expect(operations).toEqual([]);
        } else {
            const { sync } = await import('@/sync/sync');
            await sync.awaitBootstrapForegroundAcquisition();
            expect(operations).toEqual([]);
        }
    },
);

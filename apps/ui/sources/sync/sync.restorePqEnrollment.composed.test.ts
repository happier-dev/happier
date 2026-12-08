import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
    AccountPqEnrollmentMutationRequestV1Schema,
    verifyAccountPqEnrollmentV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';

import { holdLaunchCurtain } from '@/boot/launchCurtain';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';

const control = vi.hoisted(() => ({ enabled: true }));
vi.mock('@happier-dev/protocol/crypto/pqcWriterActivation', () => ({
    get pqcWriterActivationEnabled() { return control.enabled; },
}));
installDisconnectedServerSocketBoundary();

beforeAll(async () => { await import('@/sync/syncEngine'); }, 180_000);

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); dispose = undefined; });

it.each(['predecessor', 'already enrolled', 'held'] as const)(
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
        const operations: string[] = [];
        const verification: boolean[] = [];
        let authenticatedFeaturesRead = false;
        const release = holdLaunchCurtain();
        try {
            const restored = await restoreServerAccountForTest({
                serverUrl: `https://pqc-restore-${accountState.replace(' ', '-')}.example.test`,
                serverIdentityId: homeId, retainFailedColdRestore: true,
                credentials: { token, secret: encodeBase64(key, 'base64url') },
                request: async (input, init) => {
                    const route = new URL(String(input)).pathname;
                    if (route === '/v1/features' || route === '/v1/features/authenticated') {
                        if (route === '/v1/features/authenticated') authenticatedFeaturesRead = true;
                        return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
                    }
                    if (route === '/v1/account/settings') return Response.json({ settings: null, settingsVersion: 0 });
                    if (route === '/v1/account/encryption/currentness') {
                        return Response.json({
                            ...createLegacyAccountEncryptionCurrentnessFixture({ secret: key }),
                            ...(accountState === 'already enrolled' ? { pqEnrollmentAvailable: true } : {}),
                        });
                    }
                    if (route === '/v1/account/encryption' && init?.method === 'PATCH') {
                        const body = AccountPqEnrollmentMutationRequestV1Schema.parse(JSON.parse(String(init.body)));
                        operations.push(body.operation);
                        if (body.operation === 'prepare_pq_enrollment') return Response.json({ status: 'ready', ...facts });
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

        if (accountState === 'predecessor') {
            await vi.waitFor(() => expect(verification).toEqual([true]), { timeout: 5000 });
            expect(operations).toEqual(['prepare_pq_enrollment', 'enroll_pq']);
        } else {
            const { sync } = await import('@/sync/sync');
            await sync.awaitBootstrapForegroundAcquisition();
            expect(operations).toEqual([]);
        }
    },
);

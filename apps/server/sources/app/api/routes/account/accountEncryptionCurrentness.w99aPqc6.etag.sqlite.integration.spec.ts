import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import {
    ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
    ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1,
    AccountEncryptionCurrentnessResponseSchema,
} from '@happier-dev/protocol/account/encryptionMode';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import {
    AccountPqEnrollmentMutationResponseV1Schema,
    createFirstAccountPqEnrollmentFromRecoverySecretV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerAccountEncryptionRoutes } from './registerAccountEncryptionRoutes';

describe('W99A-PQC-6 Server GET /v1/account/encryption/currentness real ETag / 304 & rotation freshness', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-currentness-etag-pqc6-',
            initAuth: true,
        });
    }, 180_000);

    afterAll(async () => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        await harness?.close();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('emits content-exact SHA-256 ETag, returns 0-byte 304 when unchanged, and rotates ETag to 200 with new recipient after key rotation', async () => {
        const recoverySecret = new Uint8Array(randomBytes(32));
        const incumbent = deriveEd25519KeyPair(recoverySecret);
        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(undefined, incumbent),
                encryptionMode: 'e2ee',
            },
        });
        const homeId = await getOrCreateServerIdentityId();
        const token = await auth.createToken(account.id, undefined, {
            signIn: 'new',
            kind: 'account',
            authority: 'present_user',
        });
        const headers = { authorization: `Bearer ${token}` };

        await withAuthenticatedTestApp(registerAccountEncryptionRoutes, async (app) => {
            // 1. Enroll initial PQ recipient via the real production route.
            const prepared = await app.inject({
                method: 'PATCH',
                url: '/v1/account/encryption',
                headers,
                payload: { operation: 'prepare_pq_enrollment' },
            });
            expect(prepared.statusCode, prepared.body).toBe(200);
            const ready = AccountPqEnrollmentMutationResponseV1Schema.parse(prepared.json());
            expect(ready.status).toBe('ready');

            const initialEnrollment = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
                homeId,
                accountId: account.id,
                recoverySecret,
                randomBytes,
            });
            const enrolled = await app.inject({
                method: 'PATCH',
                url: '/v1/account/encryption',
                headers,
                payload: {
                    operation: 'enroll_pq',
                    mlDsa65Pk: initialEnrollment.binding.mlDsa65Pk,
                    xWingDraft11Pk: initialEnrollment.binding.xWingDraft11Pk,
                    incumbentSignature: initialEnrollment.incumbentSignature,
                    possessionSignature: initialEnrollment.possessionSignature,
                },
            });
            expect(enrolled.statusCode, enrolled.body).toBe(200);

            for (const path of [ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1]) {
                // 2. Cold GET -> 200 with ~8.8 KB signedXWingRecipient payload and ETag.
                const first = await app.inject({ method: 'GET', url: path, headers });
                expect(first.statusCode, first.body).toBe(200);
                const etag1 = first.headers.etag;
                expect(typeof etag1).toBe('string');
                expect(first.headers['cache-control']).toBe('private, no-cache');
                expect(first.rawPayload.byteLength).toBeGreaterThan(7_000);
                const body1 = AccountEncryptionCurrentnessResponseSchema.parse(first.json());
                expect(body1.signedXWingRecipient?.binding.xWingDraft11Pk)
                    .toBe(initialEnrollment.binding.xWingDraft11Pk);

                // 3. Repeat conditional GET with matching ETag -> 304 Not Modified with 0 body bytes.
                const unchanged = await app.inject({
                    method: 'GET',
                    url: path,
                    headers: { ...headers, 'if-none-match': String(etag1) },
                });
                expect(unchanged.statusCode).toBe(304);
                expect(unchanged.rawPayload.byteLength).toBe(0);
                expect(unchanged.headers.etag).toBe(etag1);
            }

            // 4. Capture pre-rotation ETags for both paths, then rotate the account's PQ recipient.
            const preBare = await app.inject({ method: 'GET', url: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, headers });
            const preSeal = await app.inject({ method: 'GET', url: ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, headers });
            const preBareEtag = String(preBare.headers.etag);
            const preSealEtag = String(preSeal.headers.etag);

            const rotatedXWing = await createXWingDraft11Recipient(
                deriveAccountXWingSeedV1(new Uint8Array(32).fill(91)),
            );
            const rotatedMlDsaSeed = new Uint8Array(32).fill(92);
            const rotatedDigest = encodeBase64(new Uint8Array(32).fill(93), 'base64url');
            const rotatedBinding = {
                v: 2 as const,
                homeId,
                accountId: account.id,
                ed25519Pk: encodeBase64(incumbent.publicKey, 'base64url'),
                mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(rotatedMlDsaSeed), 'base64url'),
                xWingDraft11Pk: encodeBase64(rotatedXWing.publicKey, 'base64url'),
                previousBindingDigest: rotatedDigest,
                historyDigest: rotatedDigest,
                expectedPasswordRevision: null,
                passwordEnvelopeDigest: null,
            };
            const rotatedPossessionSignature = encodeBase64(await signAccountMlDsa65(
                createAccountRecoveryRotationPossessionSigningInputV1(rotatedBinding),
                rotatedMlDsaSeed,
                randomBytes,
            ), 'base64url');
            await db.account.update({
                where: { id: account.id },
                data: {
                    pqSigningPublicKey: decodeBase64(rotatedBinding.mlDsa65Pk, 'base64url'),
                    xWingContentPublicKey: decodeBase64(rotatedBinding.xWingDraft11Pk, 'base64url'),
                    accountScopedResealComplete: false,
                    pqRecoveryRotationProofV1: {
                        binding: rotatedBinding,
                        possessionSignature: rotatedPossessionSignature,
                    },
                },
            });

            // 5. Conditional GET with stale pre-rotation ETag MUST return 200 with the NEW recipient (NEVER 304).
            for (const [path, staleEtag] of [
                [ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, preBareEtag],
                [ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, preSealEtag],
            ] as const) {
                const postRotation = await app.inject({
                    method: 'GET',
                    url: path,
                    headers: { ...headers, 'if-none-match': staleEtag },
                });
                expect(postRotation.statusCode, postRotation.body).toBe(200);
                expect(postRotation.headers.etag).toBeTruthy();
                expect(postRotation.headers.etag).not.toBe(staleEtag);
                expect(postRotation.rawPayload.byteLength).toBeGreaterThan(7_000);
                const parsed = AccountEncryptionCurrentnessResponseSchema.parse(postRotation.json());
                expect(parsed.signedXWingRecipient?.binding.xWingDraft11Pk).toBe(rotatedBinding.xWingDraft11Pk);
                expect(parsed.rotatedContentKeyFingerprint)
                    .toBe(computeAccountEncryptionMigrateKeyFingerprintV1(rotatedXWing.publicKey));

                // 6. Conditional GET with the NEW ETag settles on 0-byte 304 again.
                const postRotation304 = await app.inject({
                    method: 'GET',
                    url: path,
                    headers: { ...headers, 'if-none-match': String(postRotation.headers.etag) },
                });
                console.log(
                    `[W99A-PQC-6-METRIC] server path=${path} post_rot_status=${postRotation.statusCode} post_rot_bytes=${postRotation.rawPayload.byteLength} repeat_status=${postRotation304.statusCode} repeat_bytes=${postRotation304.rawPayload.byteLength}`,
                );
                expect(postRotation304.statusCode).toBe(304);
                expect(postRotation304.rawPayload.byteLength).toBe(0);
            }
        }, { authentication: 'real' });
    }, 120_000);
});

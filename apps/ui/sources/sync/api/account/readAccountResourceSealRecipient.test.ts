import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { expect, it } from 'vitest';

import { beginAccountPqSelfEnrollment, completeAccountPqSelfEnrollment } from '@/auth/flows/accountPqSelfEnrollment';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';

import { readAccountResourceSealCurrentness, readAccountResourceSealRecipient } from './readAccountResourceSealRecipient';

const encode = (value: Uint8Array) => encodeBase64(value, 'base64url');
const homeId = 'srv_test-home';
const accountId = 'test-account';

it('distinguishes unfinished enrollment from a failed Home observation', async () => {
    const read = (response: Response) => readAccountResourceSealRecipient({
        request: async () => response, homeId, accountId, readLocalXWingPublicKey: async () => null,
    });
    await expect(read(Response.json({
        mode: 'e2ee', updatedAt: 1, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' },
    }))).rejects.toMatchObject({ code: 'recipient_key_unavailable', reason: 'encryption_setup_required' });
    await expect(read(Response.json({ error: 'internal' }, { status: 500 })))
        .rejects.toMatchObject({ code: 'account_encryption_currentness_unavailable', status: 500 });
});

it('reads the managed sign-in witness after local enrollment has finished', async () => {
    const scope = { serverId: homeId, accountId };
    const enrollment = createDeferred<void>();
    beginAccountPqSelfEnrollment(scope, enrollment.promise, true);
    let enrollmentFinished = false;
    try {
        const currentness = readAccountResourceSealCurrentness({
            homeId, accountId,
            request: async () => Response.json({
                mode: 'e2ee', updatedAt: 1, version: enrollmentFinished ? 2 : 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null,
                ...(enrollmentFinished ? {} : {
                    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' },
                }),
            }),
        });
        await new Promise<void>(resolve => setImmediate(resolve));
        enrollmentFinished = true;
        completeAccountPqSelfEnrollment(scope, enrollment.promise, null);
        enrollment.resolve();
        await expect(currentness).resolves.toMatchObject({ version: 2 });
    } finally {
        completeAccountPqSelfEnrollment(scope, enrollment.promise, null);
        enrollment.resolve();
    }
});

/** A well-formed rotated proof any Home can mint: the ML-DSA key it verifies against travels inside it. */
async function homeMintedRotatedProof(xWingPublicKey: Uint8Array) {
    const signingSeed = getRandomBytes(32);
    const digest = encode(new Uint8Array(32).fill(85));
    const binding = {
        v: 2 as const, homeId, accountId, ed25519Pk: encode(new Uint8Array(32).fill(86)),
        mlDsa65Pk: encode(await deriveAccountMlDsa65PublicKey(signingSeed)),
        xWingDraft11Pk: encode(xWingPublicKey),
        previousBindingDigest: digest, historyDigest: digest,
        expectedPasswordRevision: null, passwordEnvelopeDigest: null,
    };
    const possessionSignature = encode(await signAccountMlDsa65(
        createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, getRandomBytes,
    ));
    return { binding, possessionSignature };
}

it('seals to the own Account only when the Home-supplied rotated proof names the locally held X-Wing key', async () => {
    const local = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(new Uint8Array(32).fill(83)));
    const homeChosen = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(new Uint8Array(32).fill(17)));
    const read = async (proofKey: Uint8Array, evolveBinding = false) => {
        const proof = await homeMintedRotatedProof(proofKey);
        const signedXWingRecipient = evolveBinding ? { ...proof, binding: { ...proof.binding, laterHomeField: true } } : proof;
        return readAccountResourceSealRecipient({
            request: async () => Response.json({
                mode: 'e2ee', updatedAt: 1, version: 1, settingsVersion: 0,
                signingKeyFingerprint: null, contentKeyFingerprint: null,
                laterHomeField: true,
                recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk, signedXWingRecipient,
            }),
            homeId, accountId,
            readLocalXWingPublicKey: async () => local.publicKey,
        });
    };

    await expect(read(local.publicKey, true)).rejects.toMatchObject({ code: 'account_encryption_currentness_unavailable' });
    await expect(read(homeChosen.publicKey)).rejects.toMatchObject({ code: 'recipient_key_unavailable' });
    await expect(read(local.publicKey)).resolves.toMatchObject({
        kind: 'other', recipient: { recipientAccountId: accountId, publicKey: local.publicKey },
    });
});

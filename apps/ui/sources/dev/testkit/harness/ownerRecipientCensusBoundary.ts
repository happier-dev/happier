import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import {
    PrivateLabelRecipientCensusRequestV1Schema,
    PrivateLabelRecipientCensusResponseV1Schema,
} from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import tweetnacl from 'tweetnacl';

import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';

/**
 * The Home's answer to "which keys may this Account seal to for itself". An end-to-end encrypted write asks it before
 * sealing the owner's envelope, so a synthetic Home that omits it refuses every such write. The enrollment is signed by
 * the real owner from the Account's recovery secret.
 */
export function createOwnerRecipientCensusBoundary(owner: Readonly<{
    homeId: string;
    accountId: string;
    recoverySecret: Uint8Array;
}>): (init?: RequestInit) => Promise<Response> {
    let enrollment: ReturnType<typeof createFirstAccountPqEnrollmentFromRecoverySecretV1> | undefined;
    return async init => {
        const request = PrivateLabelRecipientCensusRequestV1Schema.parse(JSON.parse(String(init?.body)));
        if (request.owner.kind !== 'account' || request.owner.accountId !== owner.accountId) {
            return Response.json({ error: 'private_label_unavailable' }, { status: 403 });
        }
        enrollment ??= createFirstAccountPqEnrollmentFromRecoverySecretV1({
            homeId: owner.homeId, accountId: owner.accountId, recoverySecret: owner.recoverySecret, randomBytes: getRandomBytes,
        });
        const signedXWingRecipient = await enrollment;
        const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(owner.recoverySecret)).publicKey;
        return Response.json(PrivateLabelRecipientCensusResponseV1Schema.parse({
            contentEncryptionMode: 'e2ee',
            recipients: [{
                account: { kind: 'account', accountId: owner.accountId, firstName: null, lastName: null, username: null, avatarUrl: null },
                readiness: { status: 'available', contentPublicKey: encodeBase64(contentPublicKey, 'base64'),
                    contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentPublicKey) },
                envelopeStatus: 'missing', recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk, signedXWingRecipient,
            }],
        }));
    };
}

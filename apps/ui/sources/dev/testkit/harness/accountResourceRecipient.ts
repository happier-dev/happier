import { ed25519 } from '@noble/curves/ed25519';
import nacl from 'tweetnacl';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';

export function makeClassicalAccountResourceRecipient(contentPublicKey: Uint8Array) {
    const signing = nacl.sign.keyPair();
    return {
        publicKey: Buffer.from(signing.publicKey).toString('hex'),
        contentPublicKey,
        contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey }),
    };
}

export async function makeSignedAccountResourceRecipient(input: Readonly<{
    homeId: string; accountId: string; recoverySecret: Uint8Array;
    /** The incumbent Ed25519 seed; pass the Account's own signing seed when a caller checks the enrollment against it. */
    incumbentSigningSeed?: Uint8Array;
    /** The Account ML-DSA-65 seed; pass the Account's own derived seed when a caller signs with the installed signer. */
    pqSigningSeed?: Uint8Array;
}>) {
    const { homeId, accountId, recoverySecret } = input;
    const signingSecret = input.incumbentSigningSeed ?? new Uint8Array(32).fill(52);
    const pqSeed = input.pqSigningSeed ?? new Uint8Array(32).fill(53);
    const xWingSeed = deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret));
    const xWing = await createXWingDraft11Recipient(xWingSeed);
    const encode = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');
    const binding = { v: 1 as const, homeId, accountId, ed25519Pk: encode(ed25519.getPublicKey(signingSecret)),
        predecessorInstallations: [], mlDsa65Pk: encode(await deriveAccountMlDsa65PublicKey(pqSeed)),
        xWingDraft11Pk: encode(xWing.publicKey) };
    const projection = { recipientEd25519Pk: binding.ed25519Pk, signedXWingRecipient: { binding,
        incumbentSignature: encode(ed25519.sign(createAccountPqEnrollmentSigningInput(binding), signingSecret)),
        possessionSignature: encode(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), pqSeed,
            size => new Uint8Array(size).fill(54))) } };
    const verified = await resolveVerifiedResourceRecipientV1({ ...projection, homeId, accountId });
    if (!verified) throw new Error('Expected a verified Account recipient fixture');
    return { projection, verified, xWingSeed };
}

export async function saveAccountResourceRecipientTestHome(homeId: string) {
    const serverUrl = `https://${homeId.replaceAll('_', '-')}.invalid`;
    await upsertServerProfile({ serverUrl });
    const profile = await setServerProfileIdentityForUrl(serverUrl, homeId);
    if (!profile) throw new Error('Expected a saved Home fixture');
    return profile.id;
}

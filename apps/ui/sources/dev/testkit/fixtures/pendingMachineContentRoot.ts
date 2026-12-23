import tweetnacl from 'tweetnacl';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import {
    computeAccountPqEnrollmentPredecessorInstallationId,
    createAccountPqEnrollmentSigningInput,
    createAccountPqPossessionSigningInput,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveEd25519KeyPair, signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createMachineContentRootAccountKeyProofV1, signMachineContentRootRequestV1, type MachineContentRootUpgradeRequestV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { encodeCanonicalBase64Url } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

/** One pending request from an installation on the Account's signed list: a 0.2 computer, or one the Home made and listed itself. */
export async function createPendingMachineContentRootState(scope: Readonly<{
    homeId: string; accountId: string; machineId: string; recoverySecret: Uint8Array;
    madeByHome?: true;
}>) {
    const { homeId, accountId, machineId, recoverySecret } = scope;
    const locator = deriveEd25519KeyPair(recoverySecret);
    const installation = deriveEd25519KeyPair(new Uint8Array(32).fill(3));
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const { publicKey: accountXWingPk } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret)));
    const { publicKey: installationXWingPk } = await createXWingDraft11Recipient(new Uint8Array(32).fill(4));
    const request: MachineContentRootUpgradeRequestV1 = {
        v: 1, homeId, accountId, machineId, installationId: 'installation-root-delivery',
        installationEd25519Pk: encodeCanonicalBase64Url(installation.publicKey), signInId: null,
        xwingPk: encodeCanonicalBase64Url(installationXWingPk),
    };
    const binding = {
        v: 1 as const, homeId, accountId, ed25519Pk: encodeCanonicalBase64Url(locator.publicKey),
        mlDsa65Pk: encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(signingSeed)),
        xWingDraft11Pk: encodeCanonicalBase64Url(accountXWingPk),
        predecessorInstallations: [computeAccountPqEnrollmentPredecessorInstallationId(machineId, installation.publicKey)],
    };
    return {
        enrollment: {
            binding,
            incumbentSignature: encodeCanonicalBase64Url(signEd25519Message(createAccountPqEnrollmentSigningInput(binding), locator.secretKey)),
            possessionSignature: encodeCanonicalBase64Url(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signingSeed, tweetnacl.randomBytes)),
        },
        slot: { phase: 'pending', request: { op: 'request', request, installationSignature: signMachineContentRootRequestV1(request, installation.secretKey),
            // Only a computer paired under 0.2 holds the Account's content key.
            ...(scope.madeByHome ? {} : { accountKeyProof: createMachineContentRootAccountKeyProofV1(request, deriveAccountMachineKeyFromRecoverySecret(recoverySecret)) }) } },
    };
}

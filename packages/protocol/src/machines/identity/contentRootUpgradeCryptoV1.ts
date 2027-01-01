import tweetnacl from 'tweetnacl';

import { readOwnMachineExecutorKeyPinV1, signMachineInstallationBindingV1 } from './machineInstallationBindingV1.js';

import {
    ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES,
    ACCOUNT_ML_DSA_65_SIGNATURE_BYTES,
    deriveAccountMlDsa65PublicKey,
    signAccountMlDsa65,
    verifyAccountMlDsa65,
} from '../../crypto/accountMlDsa65.js';
import {
    computeAccountPqEnrollmentPredecessorInstallationId,
    verifyAccountPqEnrollmentV1,
    type AccountPqEnrollmentBindingV1,
    type AccountPqEnrollmentV1,
} from '../../crypto/accountPqEnrollment.js';
import { matchesAccountKeyProofV1 } from '../../crypto/accountKeyProofV1.js';
import { deriveAccountMachineKeyFromRecoverySecret } from '../../crypto/accountScopedCipher.js';
import { deriveEd25519KeyPair, ED25519_PUBLIC_KEY_BYTES } from '../../crypto/ed25519.js';
import {
    XWING_DRAFT11_CIPHERTEXT_BYTES,
    XWING_DRAFT11_PUBLIC_KEY_BYTES,
    XWING_DRAFT11_SEED_BYTES,
} from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '../../crypto/keyDerivation.js';
import { openXWingBoxV1, sealXWingBoxV1 } from '../../crypto/xWingBoxV1.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '../../crypto/xWingDraft11.js';
import { decodeCanonicalBase64UrlFixedLength, encodeCanonicalBase64Url } from '../peer/mediation/strictBase64Url.js';
import {
    computeMachineContentRootCapsuleDigestV1,
    computeMachineContentRootRequestIdV1,
    createMachineContentRootAccountKeyProofV1,
    createMachineContentRootContextV1,
    createMachineContentRootDeliveryAccountKeyProofV1,
    createMachineContentRootDeliveryInputV1,
    verifyMachineContentRootRequestV1,
    type MachineContentRootUpgradeDeliveryV1,
    type MachineContentRootUpgradeStateV1,
    type MachineContentRootUpgradeOperationV1,
    type MachineContentRootUpgradeRequestOperationV1,
} from './contentRootUpgradeV1.js';

const contentRootBytes = 32;
const capsuleBytes = 1 + XWING_DRAFT11_CIPHERTEXT_BYTES + tweetnacl.secretbox.overheadLength + contentRootBytes;

type UpgradePeers = Readonly<{
    operation: MachineContentRootUpgradeRequestOperationV1;
    enrollment: unknown;
    expectedAccount: Pick<AccountPqEnrollmentBindingV1, 'homeId' | 'accountId' | 'ed25519Pk'>;
    installed: Readonly<{ machineId: string; installationId: string; publicKey: Uint8Array }>;
}>;

export type MachineContentRootSealedDeliveryV1 = Readonly<{
    delivery: MachineContentRootUpgradeDeliveryV1;
    deliverySignature: string;
    capsule: Uint8Array;
    accountKeyProof: string;
}>;

/** The Home supplies the signed installation list, so being on it is no proof that a computer belongs to the person. */
async function admitAutomaticUpgradePeers(input: UpgradePeers): Promise<AccountPqEnrollmentV1 | null> {
    const { request } = input.operation;
    if (request.signInId !== null || request.homeId !== input.expectedAccount.homeId
        || request.accountId !== input.expectedAccount.accountId || request.machineId !== input.installed.machineId
        || request.installationId !== input.installed.installationId
        || !verifyMachineContentRootRequestV1(input.operation, input.installed.publicKey)) return null;

    const enrollment = await verifyAccountPqEnrollmentV1(input.enrollment, input.expectedAccount);
    if (!enrollment) return null;
    const member = computeAccountPqEnrollmentPredecessorInstallationId(request.machineId, input.installed.publicKey);
    return enrollment.binding.predecessorInstallations.includes(member) ? enrollment : null;
}

async function deriveRecipientPublicKey(contentRoot: Uint8Array): Promise<string> {
    const seed = deriveAccountXWingSeedV1(contentRoot);
    try {
        const recipient = await createXWingDraft11Recipient(seed);
        try {
            return encodeCanonicalBase64Url(recipient.publicKey);
        } finally {
            recipient.secretKey.fill(0);
        }
    } finally {
        seed.fill(0);
    }
}

/** Seal only to a listed installation whose exact request proves it holds the Account's 0.2 content key. */
export async function sealMachineContentRootDeliveryV1(input: UpgradePeers & Readonly<{
    recoverySecret: Uint8Array;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<MachineContentRootSealedDeliveryV1 | null> {
    const enrollment = await admitAutomaticUpgradePeers(input);
    if (!enrollment || input.recoverySecret.length !== contentRootBytes) return null;
    const { request, accountKeyProof } = input.operation;
    const recipientPublicKey = decodeCanonicalBase64UrlFixedLength(request.xwingPk, XWING_DRAFT11_PUBLIC_KEY_BYTES);
    if (!recipientPublicKey) return null;
    const accountContentKey = deriveAccountMachineKeyFromRecoverySecret(input.recoverySecret);
    const contentRoot = deriveAccountContentRootV2(input.recoverySecret);
    const signingSeed = deriveAccountSigningSeedV2(input.recoverySecret);
    try {
        // Whatever the Home lists or signs itself can't prove this key, so it gets nothing.
        if (!matchesAccountKeyProofV1(accountKeyProof, createMachineContentRootAccountKeyProofV1(request, accountContentKey))) return null;
        const accountXWingPk = await deriveRecipientPublicKey(contentRoot);
        if (accountXWingPk !== enrollment.binding.xWingDraft11Pk
            || encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(signingSeed)) !== enrollment.binding.mlDsa65Pk) return null;

        const capsule = sealXWingBoxV1({
            plaintext: contentRoot, recipientPublicKey, purpose: 'daemon-root',
            context: createMachineContentRootContextV1(request),
            kem: await loadXWingDraft11(), randomBytes: input.randomBytes,
        });
        const delivery = {
            v: 1 as const,
            requestId: computeMachineContentRootRequestIdV1(request),
            accountXWingPk,
            capsuleSha256: computeMachineContentRootCapsuleDigestV1(capsule),
        };
        const signature = await signAccountMlDsa65(createMachineContentRootDeliveryInputV1(delivery), signingSeed, input.randomBytes);
        return { delivery, deliverySignature: encodeCanonicalBase64Url(signature), capsule,
            accountKeyProof: createMachineContentRootDeliveryAccountKeyProofV1(delivery, accountContentKey) };
    } finally {
        accountContentKey.fill(0);
        contentRoot.fill(0);
        signingSeed.fill(0);
    }
}

/** Prepare an exact pending slot from the captured recovery-holder scope. */
export async function preparePendingMachineContentRootDeliveryV1(input: Readonly<{
    state: MachineContentRootUpgradeStateV1;
    homeId: string;
    accountId: string;
    machineId: string;
    recoverySecret: Uint8Array;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<Extract<MachineContentRootUpgradeOperationV1, { op: 'deliver' }> | null> {
    const { state, homeId, accountId, machineId, recoverySecret, randomBytes } = input;
    if (recoverySecret.length !== contentRootBytes || state.slot?.phase !== 'pending') return null;
    const operation = state.slot.request;
    const { installationId, installationEd25519Pk } = operation.request;
    const publicKey = decodeCanonicalBase64UrlFixedLength(installationEd25519Pk, ED25519_PUBLIC_KEY_BYTES);
    if (!publicKey) return null;
    const locator = deriveEd25519KeyPair(recoverySecret);
    try {
        const sealed = await sealMachineContentRootDeliveryV1({
            operation, recoverySecret, randomBytes, enrollment: state.enrollment,
            expectedAccount: { homeId, accountId, ed25519Pk: encodeCanonicalBase64Url(locator.publicKey) },
            installed: { machineId, installationId, publicKey },
        });
        return sealed ? { op: 'deliver', sealed: { ...sealed, capsule: encodeCanonicalBase64Url(sealed.capsule) } } : null;
    } finally {
        locator.secretKey.fill(0);
    }
}

/** The recovery holder speaks for the Full installation that sealed these exact keys with its current root. */
export async function prepareMissingMachineInstallationBindingV1(input: Parameters<typeof preparePendingMachineContentRootDeliveryV1>[0]):
    Promise<Extract<MachineContentRootUpgradeOperationV1, { op: 'bindInstallation' }> | null> {
    const { state, homeId, accountId, machineId, recoverySecret, randomBytes } = input;
    const candidate = state.installationBindingCandidate;
    const account = state.enrollment.binding;
    if (!candidate || recoverySecret.length !== contentRootBytes || account.homeId !== homeId || account.accountId !== accountId) return null;
    const { installationKeySelfBindingV1, ...facts } = candidate;
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    try {
        if (!readOwnMachineExecutorKeyPinV1({ homeId, accountId, contentRoot, machine: {
            id: machineId, installationId: facts.installationId, installationKeySelfBindingV1,
            installationMlDsa65PublicKey: facts.installationMlDsa65Pk, installationXWingPublicKey: facts.installationXWingPk,
        } })) return null;
        if (await deriveRecipientPublicKey(contentRoot) !== account.xWingDraft11Pk) return null;
        const binding = await signMachineInstallationBindingV1({
            payload: { v: 1, homeId, accountId, machineId, ...facts },
            recoverySecret, accountMlDsa65Pk: account.mlDsa65Pk, randomBytes,
        });
        return binding ? { op: 'bindInstallation', binding } : null;
    } finally {
        contentRoot.fill(0);
    }
}

export async function verifyMachineContentRootDeliveryV1(
    sealed: MachineContentRootSealedDeliveryV1,
    request: MachineContentRootUpgradeRequestOperationV1['request'],
    enrollment: AccountPqEnrollmentV1,
): Promise<boolean> {
    const { capsule, delivery, deliverySignature } = sealed;
    if (capsule.length !== capsuleBytes || delivery.requestId !== computeMachineContentRootRequestIdV1(request)
        || delivery.accountXWingPk !== enrollment.binding.xWingDraft11Pk
        || delivery.capsuleSha256 !== computeMachineContentRootCapsuleDigestV1(capsule)) return false;

    const signature = decodeCanonicalBase64UrlFixedLength(deliverySignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
    const publicKey = decodeCanonicalBase64UrlFixedLength(enrollment.binding.mlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    return signature !== null && publicKey !== null
        && await verifyAccountMlDsa65(createMachineContentRootDeliveryInputV1(delivery), signature, publicKey);
}

/**
 * Prove the delivery before the daemon writes any custody. A computer that holds only the 0.2 content key has nothing
 * to check the enrollment against, because the Home sends it: the proof under that key is what shows a device of this
 * Account sealed this root.
 */
export async function openMachineContentRootDeliveryV1(input: UpgradePeers & Readonly<{
    sealed: MachineContentRootSealedDeliveryV1;
    /** The Account's 0.2 content key this computer stored when it was paired. */
    legacySecret: Uint8Array;
    installationXWingSeed: Uint8Array;
}>): Promise<Uint8Array | null> {
    const enrollment = await admitAutomaticUpgradePeers(input);
    if (!enrollment || input.legacySecret.length !== contentRootBytes
        || input.installationXWingSeed.length !== XWING_DRAFT11_SEED_BYTES
        || !matchesAccountKeyProofV1(input.sealed.accountKeyProof,
            createMachineContentRootDeliveryAccountKeyProofV1(input.sealed.delivery, input.legacySecret))) return null;

    const { request } = input.operation;
    if (!await verifyMachineContentRootDeliveryV1(input.sealed, request, enrollment)) return null;
    const seed = new Uint8Array(input.installationXWingSeed);
    try {
        const recipient = await createXWingDraft11Recipient(seed);
        try {
            if (encodeCanonicalBase64Url(recipient.publicKey) !== request.xwingPk) return null;
            const root = openXWingBoxV1({
                envelope: input.sealed.capsule, recipient, purpose: 'daemon-root',
                context: createMachineContentRootContextV1(request), kem: await loadXWingDraft11(),
            });
            if (!root) return null;
            let accepted = false;
            try {
                accepted = root.length === contentRootBytes
                    && await deriveRecipientPublicKey(root) === enrollment.binding.xWingDraft11Pk;
                return accepted ? root : null;
            } finally {
                if (!accepted) root.fill(0);
            }
        } finally {
            recipient.secretKey.fill(0);
        }
    } finally {
        seed.fill(0);
    }
}

import { installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes } from "node:crypto";
import { encodeHex } from "privacy-kit";
import tweetnacl from "tweetnacl";

import {
    computeAccountPqBindingDigestV1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1,
} from "@happier-dev/protocol/auth/accountRecoveryRotation";
import { sealAccountRecoveryHistoryV1 } from "@happier-dev/protocol/auth/recoveryHistoryV1";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from "@happier-dev/protocol/crypto/keyDerivation";
import { computeMachineContentRootRequestIdV1, createMachineContentRootDirectAcknowledgementInputV1, signMachineContentRootRequestV1,
    type MachineContentRootUpgradeSlotV1 } from "@happier-dev/protocol/machines/identity/contentRootUpgradeV1";
import type { XWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingBoxV1";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";

import { admitAccountPqEnrollmentInTx } from "@/app/encryption/accountContentKeyAdmission";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";

export type RotatedE2eeAccountFixture = Readonly<{
    accountId: string;
    tokenEpoch: number;
    /** The retired classical content key pair the Account row still carries. */
    retiredContent: tweetnacl.BoxKeyPair;
    rotatedRoot: Uint8Array;
    /** The current Account X-Wing recipient after the rotation. */
    currentRecipient: XWingDraft11Recipient;
}>;

const encode = (value: Uint8Array) => Buffer.from(value).toString("base64url");

/**
 * An E2EE Account that enrolled its PQ binding and then rotated its recovery key,
 * persisted exactly as the rotation commit stores it.
 */
export async function createRotatedE2eeAccount(options: Readonly<{
    seed?: number;
    existingAccountId?: string;
    beforeEnrollment?: (accountId: string, retainedContent: tweetnacl.BoxKeyPair) => Promise<void>;
    beforeRotation?: (accountId: string, retainedContentPublicKey: Uint8Array, predecessorRecipient: XWingDraft11Recipient) => Promise<void>;
}> = {}): Promise<RotatedE2eeAccountFixture> {
    const seed = options.seed;
    const recoverySecret = seed === undefined ? randomBytes(32) : new Uint8Array(32).fill(seed);
    const incumbent = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
    const retiredContent = tweetnacl.box.keyPair();
    const keys = {
        publicKey: encodeHex(new Uint8Array(incumbent.publicKey)),
        encryptionMode: "e2ee",
        contentPublicKey: Buffer.from(retiredContent.publicKey),
        contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({
            accountSigningSecretKey: incumbent.secretKey, contentPublicKey: retiredContent.publicKey,
        })),
    };
    const account = options.existingAccountId
        ? await db.account.update({ where: { id: options.existingAccountId }, data: keys })
        : await db.account.create({ data: keys });
    await options.beforeEnrollment?.(account.id, retiredContent);
    const homeId = await getOrCreateServerIdentityId();
    const prepared = await inTx(tx => admitAccountPqEnrollmentInTx(tx, account.id, { operation: "prepare_pq_enrollment" }));
    if (prepared.status !== "ready") throw new Error("Expected Account enrollment preparation");
    const root = deriveAccountContentRootV2(recoverySecret);
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(root));
    const binding = { v: 1 as const, homeId, accountId: account.id, ed25519Pk: prepared.ed25519Pk,
        predecessorInstallations: prepared.predecessorInstallations,
        mlDsa65Pk: encode(await deriveAccountMlDsa65PublicKey(signingSeed)), xWingDraft11Pk: encode(recipient.publicKey) };
    const enrolled = await inTx(async tx => admitAccountPqEnrollmentInTx(tx, account.id, {
        operation: "enroll_pq", mlDsa65Pk: binding.mlDsa65Pk, xWingDraft11Pk: binding.xWingDraft11Pk,
        incumbentSignature: encode(tweetnacl.sign.detached(createAccountPqEnrollmentSigningInput(binding), incumbent.secretKey)),
        possessionSignature: encode(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signingSeed, randomBytes)),
    }));
    if (enrolled.status !== "enrolled") throw new Error("Expected the outgoing Account binding");
    await options.beforeRotation?.(account.id, retiredContent.publicKey, recipient);

    const rotatedSecret = seed === undefined ? randomBytes(32) : new Uint8Array(32).fill((seed + 12) % 256);
    const rotatedRoot = deriveAccountContentRootV2(rotatedSecret);
    const rotatedSigningSeed = deriveAccountSigningSeedV2(rotatedSecret);
    const rotatedSigningKey = await deriveAccountMlDsa65PublicKey(rotatedSigningSeed);
    const currentRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(rotatedRoot));
    const history = sealAccountRecoveryHistoryV1({
        scope: { homeId, accountId: account.id, locator: incumbent.publicKey }, recoverySecret: rotatedSecret,
        legacyContentKey: retiredContent.secretKey, legacySecretboxKey: recoverySecret,
        predecessorContentRoots: [root], randomBytes: tweetnacl.randomBytes,
    });
    const rotatedBinding = {
        v: 2 as const, homeId, accountId: account.id, ed25519Pk: binding.ed25519Pk,
        mlDsa65Pk: encode(rotatedSigningKey), xWingDraft11Pk: encode(currentRecipient.publicKey),
        previousBindingDigest: computeAccountPqBindingDigestV1(enrolled.enrollment),
        historyDigest: computeAccountRecoveryHistoryDigestV1(history),
        expectedPasswordRevision: null, passwordEnvelopeDigest: null,
    };
    await db.account.update({ where: { id: account.id }, data: {
        pqSigningPublicKey: Buffer.from(rotatedSigningKey), xWingContentPublicKey: Buffer.from(currentRecipient.publicKey),
        pqRecoveryHistoryCapsule: Buffer.from(history), pqRecoveryRotationProofV1: {
            binding: rotatedBinding, possessionSignature: encode(await signAccountMlDsa65(
                createAccountRecoveryRotationPossessionSigningInputV1(rotatedBinding), rotatedSigningSeed, randomBytes,
            )),
        },
    } });
    return { accountId: account.id, tokenEpoch: account.tokenEpoch, retiredContent, rotatedRoot, currentRecipient };
}

/** The durable acknowledgement an own Machine stores once it holds the Account's current content root. */
export async function createReadyMachineContentRootSlot(input: Readonly<{
    accountId: string;
    machineId: string;
    installationId: string;
    installation: Pick<ReturnType<typeof installationKeyPairFixture>, 'ed25519PublicKey' | 'secretKey'>;
    currentRecipient: RotatedE2eeAccountFixture["currentRecipient"];
    signInId?: string;
    /** The computer's own X-Wing key, where its row names one. */
    installationXWingPublicKey?: Uint8Array;
}>): Promise<MachineContentRootUpgradeSlotV1> {
    const { accountId, machineId, installationId, installation, currentRecipient } = input;
    const request = { v: 1 as const, homeId: await getOrCreateServerIdentityId(), accountId, machineId, installationId, signInId: input.signInId ?? null,
        installationEd25519Pk: encode(installation.ed25519PublicKey), xwingPk: encode(input.installationXWingPublicKey ?? currentRecipient.publicKey) };
    const acknowledgement = { v: 1 as const, requestId: computeMachineContentRootRequestIdV1(request),
        accountXWingPk: encode(currentRecipient.publicKey), source: "local-recovery" as const };
    return { phase: "ready", request: { op: "request", request,
        installationSignature: signMachineContentRootRequestV1(request, installation.secretKey) }, acknowledgement,
        installationSignature: encode(tweetnacl.sign.detached(
            createMachineContentRootDirectAcknowledgementInputV1(acknowledgement), installation.secretKey)) };
}

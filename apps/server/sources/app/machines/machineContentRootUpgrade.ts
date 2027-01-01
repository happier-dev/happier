import { isInitialAccountPqBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, verifyAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { ED25519_SIGNATURE_BYTES, verifyEd25519Signature } from "@happier-dev/protocol/crypto/ed25519";
import { verifyMachineContentRootDeliveryV1 } from "@happier-dev/protocol/machines/identity/contentRootUpgradeCryptoV1";
import {
    buildMachineContentRootUpgradePathV1,
    computeMachineContentRootRequestIdV1,
    createMachineContentRootAcknowledgementInputV1,
    createMachineContentRootDirectAcknowledgementInputV1,
    decodeMachineContentRootCapsuleV1,
    MachineContentRootUpgradeSlotV1Schema,
    verifyMachineContentRootRequestV1,
    type MachineContentRootUpgradeOperationV1,
    type MachineContentRootUpgradeSlotV1,
    type MachineContentRootUpgradeStateV1,
} from "@happier-dev/protocol/machines/identity/contentRootUpgradeV1";
import { isPlainMachineDataKeyMarker } from "@happier-dev/protocol/machines/machineStoredContent";
import { decodeCanonicalBase64UrlFixedLength, encodeCanonicalBase64Url } from "@happier-dev/protocol/machines/peer/mediation/strictBase64Url";
import type { FastifyRequest } from "fastify";
import { MachineInstallationBindingV1Schema } from "@happier-dev/protocol/machines/identity/installationKeySchemas";

import { auth } from "@/app/auth/auth";
import { isMachineCliSignIn } from "@/app/auth/accountSignIns";
import { completeAccountContentRootUpgradeInTx } from "@/app/encryption/completeAccountContentRootUpgrade";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { readAccountPqRecipientEnrollmentInTx } from "@/app/encryption/accountContentKeyAdmission";
import { acquireAccountSessionOwnerMetadataFenceInTx, AccountSessionOwnerMetadataFenceAccountNotFoundError } from "@/app/encryption/accountSessionOwnerMetadataFence";
import {
    PluginInstallationPublisherProofError,
    verifyPluginInstallationPublisherHeader,
} from "@/app/plugins/installations/publisherProof";
import { publishRetainedWorkflowRunReadinessWakesInTx } from "@/app/workflows/workflowRunMachineRouting";
import type { Tx } from "@/storage/inTx";
import { isMachineContentRootUpgradeReady } from "./machineContentRootReadiness";
import { readMissingMachineInstallationBindingCandidate, recordMissingMachineInstallationBindingInTx } from "./installationIdentityUpdate";
import {
    isMachinePredecessorInstallationEnrolled, ownPersistentMachineContentReaderWhere,
    readCurrentMachinePredecessorInstallationInTx, readMachinePredecessorInstallationInTx,
} from "./machinePredecessorInstallations";

type Request = Pick<FastifyRequest, "userId" | "authTokenKind" | "authAuthority" | "authLegacySignIn" | "authMachineId"
    | "authTokenEpoch" | "authSignInId" | "authTerminalPairingClaimConsumed" | "method" | "headers">;
type Result =
    | Readonly<{ status: 200; state: MachineContentRootUpgradeStateV1 }>
    | Readonly<{ status: 200; phase: MachineContentRootUpgradeSlotV1["phase"] }>
    | Readonly<{ status: 204 }>
    | Readonly<{ status: 403 | 409 }>;

function isInstallationSignatureValid(message: Uint8Array, encodedSignature: string, key: Uint8Array): boolean {
    const signature = decodeCanonicalBase64UrlFixedLength(encodedSignature, ED25519_SIGNATURE_BYTES);
    return signature !== null && verifyEd25519Signature(message, signature, key);
}

/** Run exact upgrade admission and transition under the same Account fence as Machine lifecycle changes. */
export async function machineContentRootUpgradeInTx(
    tx: Tx,
    request: Request,
    machineId: string,
    operation?: MachineContentRootUpgradeOperationV1,
): Promise<Result> {
    const forbidden = { status: 403 } as const;
    const conflict = { status: 409 } as const;
    const accountId = request.userId;
    const legacy = request.authLegacySignIn === true;
    // The app holds the Account's root; this computer's own CLI sign-in (terminal or bound Account sign-in) holds only its Machine.
    const machineSignIn = isMachineCliSignIn(request);
    const holder = !legacy && request.authAuthority === "present_user" && request.authTokenKind === "account" && !machineSignIn;
    const direct = operation?.op === "acknowledge" && "ack" in operation ? operation : null;
    const ownSignIn = !legacy && (holder || machineSignIn);
    if (legacy ? !["account", "terminal"].includes(request.authTokenKind ?? "") : !ownSignIn) return forbidden;
    if ((direct && legacy) || ((operation?.op === "deliver" || operation?.op === "bindInstallation") && !holder)
        || (operation?.op === "request" && !legacy)) return forbidden;

    if (operation) {
        try {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, "exclusive");
        } catch (error) {
            if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) return forbidden;
            throw error;
        }
    }
    const account = await tx.account.findUnique({
        where: { id: accountId, encryptionMode: "e2ee" },
        select: { accountScopedWriteV2At: true },
    });
    if (!account) return forbidden;
    const machine = await tx.machine.findFirst({
        where: { id: machineId, accountId, ...ownPersistentMachineContentReaderWhere },
        select: { id: true, installationId: true, installationPublicKey: true, signInId: true,
            dataEncryptionKey: true, contentRootUpgradeV1: true, installationXWingPublicKey: true,
            installationMlDsa65PublicKey: true, installationBinding: true, installationKeySelfBindingV1: true },
    });
    if (!machine?.installationId || machine.installationPublicKey?.byteLength !== 32
        || isPlainMachineDataKeyMarker(machine.dataEncryptionKey)) return forbidden;

    const installationRead = !operation && (legacy || !holder || request.authSignInId === machine.signInId);
    if (installationRead) {
        try {
            await verifyPluginInstallationPublisherHeader({
                accountId, expectedMachineId: machineId, machineReader: tx, request,
                required: true, path: buildMachineContentRootUpgradePathV1(machineId),
            });
        } catch (error) {
            if (error instanceof PluginInstallationPublisherProofError) return forbidden;
            throw error;
        }
    }

    const installation = {
        installationId: machine.installationId,
        installationPublicKey: machine.installationPublicKey,
    };
    if (legacy && !await readCurrentMachinePredecessorInstallationInTx(tx, {
        machineId, credential: { userId: accountId, legacySignIn: true, tokenEpoch: request.authTokenEpoch }, installation,
    })) return forbidden;
    if (!legacy && (!request.authSignInId || !await auth.isSignedCredentialCurrent(tx, {
        accountId, tokenEpoch: request.authTokenEpoch, signInId: request.authSignInId,
    }))) return forbidden;

    if (!legacy && !holder && request.authSignInId !== machine.signInId) return forbidden;

    const enrollment = await readAccountPqRecipientEnrollmentInTx(tx, accountId);
    if (!enrollment) return conflict;
    const binding = enrollment.binding;
    if (operation?.op === "bindInstallation") {
        const result = await recordMissingMachineInstallationBindingInTx(tx, { ...machine, accountId }, binding, operation.binding);
        if (result === "refused") return forbidden;
        if (result === "stored") {
            await markAccountChanged(tx, { accountId, kind: "machine", entityId: machineId, hint: { installationBindingStep: "signed" } });
        }
        return { status: 204 };
    }

    const parsedSlot = MachineContentRootUpgradeSlotV1Schema.safeParse(machine.contentRootUpgradeV1);
    if (machine.contentRootUpgradeV1 !== null && !parsedSlot.success) return conflict;
    const slot = parsedSlot.success ? parsedSlot.data : null;
    const proposed = direct?.request ?? (operation?.op === "request" ? operation : slot?.request);
    const isCurrentRequest = proposed && proposed.request.homeId === binding.homeId
        && proposed.request.accountId === accountId && proposed.request.machineId === machineId
        && proposed.request.installationId === installation.installationId
        && proposed.request.signInId === machine.signInId
        && (!machine.installationXWingPublicKey
            || proposed.request.xwingPk === encodeCanonicalBase64Url(machine.installationXWingPublicKey))
        && verifyMachineContentRootRequestV1(proposed, installation.installationPublicKey);

    const automatic = !direct && (legacy || slot !== null && slot.request.request.signInId === null);
    if (automatic && (machine.signInId !== null || !isMachinePredecessorInstallationEnrolled(binding, machine))) return forbidden;
    if (automatic && !legacy && !await readMachinePredecessorInstallationInTx(tx, accountId, machineId)) return forbidden;
    if (!operation) {
        if (slot && !isCurrentRequest) return forbidden;
        if (slot?.phase === "ready" && !isMachineContentRootUpgradeReady(machine, binding)) return forbidden;
        if (legacy && account.accountScopedWriteV2At !== null && slot?.phase !== "ready") return conflict;
        const candidate = holder && !installationRead ? readMissingMachineInstallationBindingCandidate(machine) : undefined;
        const signed = installationRead ? MachineInstallationBindingV1Schema.safeParse(machine.installationBinding) : undefined;
        return { status: 200, state: {
            enrollment,
            slot: installationRead || slot?.phase === "pending" ? slot : null,
            ...(candidate ? { installationBindingCandidate: candidate } : {}),
            ...(signed?.success ? { signedInstallationBinding: signed.data } : {}),
        } };
    }

    if (!isCurrentRequest || !proposed) return forbidden;
    if (!direct && (!automatic || (!legacy && operation.op !== "deliver"))) return forbidden;
    const requestId = computeMachineContentRootRequestIdV1(proposed.request);
    const sameRequest = slot && requestId === computeMachineContentRootRequestIdV1(slot.request.request);
    if (slot && !sameRequest) return conflict;

    const write = async (value: MachineContentRootUpgradeSlotV1): Promise<Result> => {
        await tx.machine.update({ where: { id: machineId }, data: { contentRootUpgradeV1: value }, select: { id: true } });
        const cursor = await markAccountChanged(tx, { accountId, kind: "machine", entityId: machineId, hint: { contentRootUpgradePhase: value.phase } });
        if (value.phase === "ready") {
            if (isInitialAccountPqBindingProof(enrollment)) await completeAccountContentRootUpgradeInTx(tx, accountId, enrollment);
            await publishRetainedWorkflowRunReadinessWakesInTx(tx, {
                accountId, machine: { machineId, installationId: installation.installationId }, cursor,
            });
        }
        return { status: 200, phase: value.phase };
    };

    if (direct) {
        const { ack, installationSignature, accountSignature } = direct;
        if (!machine.signInId || machine.signInId !== request.authSignInId || ack.requestId !== requestId
            || ack.accountXWingPk !== binding.xWingDraft11Pk) return forbidden;
        const message = createMachineContentRootDirectAcknowledgementInputV1(ack);
        if (!isInstallationSignatureValid(message, installationSignature, installation.installationPublicKey)) return forbidden;

        if (ack.source === "paired") {
            if (!request.authTerminalPairingClaimConsumed || request.authTokenKind !== "terminal"
                || accountSignature !== undefined) return forbidden;
        } else {
            const signature = accountSignature && decodeCanonicalBase64UrlFixedLength(accountSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
            const key = decodeCanonicalBase64UrlFixedLength(binding.mlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
            if (!signature || !key || !await verifyAccountMlDsa65(message, signature, key)) return forbidden;
        }
        if (slot?.phase === "ready") return { status: 200, phase: "ready" };
        if (slot) return conflict;
        return write({ phase: "ready", request: proposed, acknowledgement: ack, installationSignature });
    }

    if (operation.op === "request") {
        if (account.accountScopedWriteV2At !== null) return conflict;
        // The computer replaces its own waiting request when that one lacks its current key proof.
        const replaces = slot?.phase === "pending" && proposed.accountKeyProof !== undefined
            && proposed.accountKeyProof !== slot.request.accountKeyProof;
        return slot && !replaces ? { status: 200, phase: slot.phase } : write({ phase: "pending", request: proposed });
    }
    if (!slot) return conflict;
    if (operation.op === "deliver") {
        if (account.accountScopedWriteV2At !== null) return conflict;
        const capsule = decodeMachineContentRootCapsuleV1(operation.sealed.capsule);
        if (!isInitialAccountPqBindingProof(enrollment) || !capsule || !await verifyMachineContentRootDeliveryV1({ ...operation.sealed, capsule }, proposed.request, enrollment)) return forbidden;
        return slot.phase === "pending" ? write({ phase: "delivered", request: proposed, sealed: operation.sealed })
            : { status: 200, phase: slot.phase };
    }

    if (!legacy || !("delivery" in operation)) return forbidden;
    const { delivery, installationSignature } = operation;
    const admittedDelivery = slot.phase === "delivered" ? slot.sealed.delivery
        : slot.phase === "ready" && "capsuleSha256" in slot.acknowledgement ? slot.acknowledgement : null;
    if (!admittedDelivery || delivery.requestId !== admittedDelivery.requestId
        || delivery.capsuleSha256 !== admittedDelivery.capsuleSha256
        || delivery.accountXWingPk !== admittedDelivery.accountXWingPk
        || delivery.accountXWingPk !== binding.xWingDraft11Pk
        || !isInstallationSignatureValid(createMachineContentRootAcknowledgementInputV1(delivery),
            installationSignature, installation.installationPublicKey)) return forbidden;
    return slot.phase === "ready" ? { status: 200, phase: "ready" }
        : write({ phase: "ready", request: proposed, acknowledgement: delivery, installationSignature });
}

import {
    inspectTerminalProvisioningV3Payload,
    resolveTerminalProvisioningVariantV2,
    TERMINAL_PROVISIONING_MAX_RESPONSE_BYTES,
    type TerminalProvisioningV2Response,
} from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import * as privacyKit from "privacy-kit";

import { deriveAccountEncryptionCurrentnessFromRow, readCurrentAccountPqBindingInTx } from "@/app/encryption/accountContentKeyAdmission";
import { canWriteClassicalRecipientEnvelopeSetInTx } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import type { Tx } from '@/storage/inTx';

const PROVISIONING_RESPONSE_MAX_BASE64_CHARACTERS = 512;

export type ProvisioningResponseKind = TerminalProvisioningV2Response["type"];

export type ProvisioningResponsePolicyResult =
    | Readonly<{ status: "accepted"; kind: ProvisioningResponseKind }>
    | Readonly<{ status: "recipient_key_unavailable"; reason: "encryption_inconsistent" }>
    | Readonly<{
        status: "rejected";
        reason:
            | "invalid_provisioning_response"
            | "provisioning_kind_mismatch"
            | "provisioning_material_unavailable";
    }>;

/** Parse the public outer provisioning variant without opening its ciphertext. */
export function inspectProvisioningResponseKind(
    responseBase64: string,
    allowAccountSigningKeyPin = false,
    allowRestrictedMachine = false,
): ProvisioningResponseKind | null {
    const maxLength = allowAccountSigningKeyPin || allowRestrictedMachine
        ? 4 * Math.ceil(TERMINAL_PROVISIONING_MAX_RESPONSE_BYTES / 3)
        : PROVISIONING_RESPONSE_MAX_BASE64_CHARACTERS;
    if (responseBase64.length === 0 || responseBase64.length > maxLength) {
        return null;
    }
    let payload: Uint8Array<ArrayBuffer>;
    try {
        payload = privacyKit.decodeBase64(responseBase64);
    } catch {
        return null;
    }
    if (privacyKit.encodeBase64(payload) !== responseBase64) return null;
    return inspectTerminalProvisioningV3Payload(payload, { allowAccountSigningKeyPin, supportsRestrictedMachine: allowRestrictedMachine })?.type ?? null;
}

/**
 * Server admission for an approver-supplied terminal or Home QR provisioning response.
 *
 * The protocol owner identifies only the public outer variant. The requester authenticates and opens the
 * response with the private pairing secret. The server supplies the authoritative persisted Account
 * mode/currentness decision and never derives or inspects private Account key material.
 */
export async function evaluateProvisioningResponsePolicy(input: Readonly<{
    tx: Tx;
    accountId: string;
    account: Readonly<{
        publicKey: string | null;
        encryptionMode: string | null;
        contentPublicKey: Uint8Array | null;
        contentPublicKeySig: Uint8Array | null;
        pqRecoveryRotationProofV1: unknown;
    }>;
    responseBase64: string;
    responseKind: ProvisioningResponseKind;
    allowRotatedTerminal?: boolean;
    allowAccountSigningKeyPin?: boolean;
    allowRestrictedMachine?: boolean;
}>): Promise<ProvisioningResponsePolicyResult> {
    const kind = inspectProvisioningResponseKind(input.responseBase64, input.allowAccountSigningKeyPin, input.allowRestrictedMachine);
    if (!kind) {
        return { status: "rejected", reason: "invalid_provisioning_response" };
    }
    if (kind !== input.responseKind) {
        return { status: "rejected", reason: "provisioning_kind_mismatch" };
    }

    const currentness = deriveAccountEncryptionCurrentnessFromRow(input.account);
    if (currentness.status !== "ready") {
        return { status: "rejected", reason: "provisioning_material_unavailable" };
    }
    const encryptionMode = currentness.currentness.encryptionMode;
    if (kind === "restricted") {
        return encryptionMode === 'e2ee'
            && await readCurrentAccountPqBindingInTx(input.tx, input.accountId)
            ? { status: "accepted", kind }
            : { status: "rejected", reason: "provisioning_material_unavailable" };
    }
    const rotatedBinding = encryptionMode === 'e2ee' && input.account.pqRecoveryRotationProofV1 !== null;
    if (encryptionMode === 'e2ee' && !rotatedBinding && !await canWriteClassicalRecipientEnvelopeSetInTx(input.tx, [input.accountId])) {
        return { status: "recipient_key_unavailable", reason: "encryption_inconsistent" };
    }
    const expected = resolveTerminalProvisioningVariantV2({ encryptionMode, rotatedBinding });
    if (expected !== kind) {
        return { status: "rejected", reason: "provisioning_kind_mismatch" };
    }
    if (expected === 'rotatedContent' && (!input.allowRotatedTerminal
        || (await readCurrentAccountPqBindingInTx(input.tx, input.accountId))?.binding.v !== 2)) {
        return { status: "rejected", reason: "provisioning_material_unavailable" };
    }
    return { status: "accepted", kind };
}

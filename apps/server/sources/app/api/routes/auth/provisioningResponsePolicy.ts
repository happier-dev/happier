import { inspectTerminalProvisioningV3Payload, resolveTerminalProvisioningVariantV2, type TerminalProvisioningV2Response } from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import * as privacyKit from "privacy-kit";

import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";

const PROVISIONING_RESPONSE_MAX_BASE64_CHARACTERS = 512;

export type ProvisioningResponseKind = TerminalProvisioningV2Response["type"];

export type ProvisioningResponsePolicyResult =
    | Readonly<{ status: "accepted"; kind: ProvisioningResponseKind }>
    | Readonly<{
        status: "rejected";
        reason:
            | "invalid_provisioning_response"
            | "provisioning_kind_mismatch"
            | "provisioning_material_unavailable";
    }>;

/** Parse the public outer provisioning variant without opening its ciphertext. */
export function inspectProvisioningResponseKind(responseBase64: string): ProvisioningResponseKind | null {
    if (responseBase64.length === 0 || responseBase64.length > PROVISIONING_RESPONSE_MAX_BASE64_CHARACTERS) {
        return null;
    }
    let payload: Uint8Array<ArrayBuffer>;
    try {
        payload = privacyKit.decodeBase64(responseBase64);
    } catch {
        return null;
    }
    if (privacyKit.encodeBase64(payload) !== responseBase64) return null;
    return inspectTerminalProvisioningV3Payload(payload)?.type ?? null;
}

/**
 * Server admission for an approver-supplied terminal or Home QR provisioning response.
 *
 * The protocol owner identifies only the public outer variant. The requester authenticates and opens the
 * response with the private pairing secret. The server supplies the authoritative persisted Account
 * mode/currentness decision and never derives or inspects private Account key material.
 */
export function evaluateProvisioningResponsePolicy(input: Readonly<{
    account: Readonly<{
        publicKey: string | null;
        encryptionMode: string | null;
        contentPublicKey: Uint8Array | null;
        contentPublicKeySig: Uint8Array | null;
    }>;
    responseBase64: string;
    responseKind: ProvisioningResponseKind;
}>): ProvisioningResponsePolicyResult {
    const kind = inspectProvisioningResponseKind(input.responseBase64);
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
    const expected = resolveTerminalProvisioningVariantV2({
        encryptionMode: currentness.currentness.encryptionMode,
    });
    if (expected !== kind) {
        return { status: "rejected", reason: "provisioning_kind_mismatch" };
    }
    return { status: "accepted", kind };
}

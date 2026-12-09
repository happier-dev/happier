import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encodeBase64 } from "privacy-kit";
import { SESSION_DATA_KEY_ENVELOPE_BYTES_V1 } from "@happier-dev/protocol";
import { ENCRYPTED_DATA_KEY_ENVELOPE_SUITES, ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput, verifyAccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { encodeBase64 as encodeProtocolBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import tweetnacl from 'tweetnacl';

import type { AccountRecipientEnvelopeReadiness } from "@/app/encryption/accountRecipientEnvelopeReadiness";

import { admitDirectSessionRecipientEnvelope } from "./sessionDataKeyEnvelopeAdmission";

/** Structurally canonical: exact length and the v1 version byte. */
const validEnvelopeB64 = encodeBase64(new Uint8Array(SESSION_DATA_KEY_ENVELOPE_BYTES_V1));
const ready: AccountRecipientEnvelopeReadiness = {
    status: "available",
    binding: {
        contentPublicKey: new Uint8Array(32).fill(1),
        contentPublicKeySignature: new Uint8Array(64).fill(2),
        contentPublicKeyFingerprint: "fingerprint",
    },
};
const notReady = (reason: "plain_account" | "encryption_setup_required" | "encryption_inconsistent") =>
    ({ status: "unavailable", reason }) as const satisfies AccountRecipientEnvelopeReadiness;

describe("admitDirectSessionRecipientEnvelope", () => {
    it("rejects a stale OTHER after X-Wing rotation with unchanged predecessor readiness", async () => {
        const bytes = new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_SUITES[ENCRYPTED_DATA_KEY_OTHER_TAG].bytes);
        bytes[0] = ENCRYPTED_DATA_KEY_OTHER_TAG;
        const encryptedDataKey = encodeBase64(bytes);
        const signer = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(16));
        const mlDsaSeed = new Uint8Array(32).fill(17);
        const expected = { homeId: "srv_session_share", accountId: "recipient",
            ed25519Pk: encodeProtocolBase64(signer.publicKey, 'base64url') };
        const mlDsa65Pk = encodeProtocolBase64(await deriveAccountMlDsa65PublicKey(mlDsaSeed), 'base64url');
        const admit = async (seedByte: number) => {
            const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(seedByte));
            const binding = { ...expected, v: 1 as const, mlDsa65Pk, predecessorInstallations: [],
                xWingDraft11Pk: encodeProtocolBase64(recipient.publicKey, 'base64url') };
            const admitted = await verifyAccountPqEnrollmentV1({
                binding,
                incumbentSignature: encodeProtocolBase64(tweetnacl.sign.detached(
                    createAccountPqEnrollmentSigningInput(binding), signer.secretKey), 'base64url'),
                possessionSignature: encodeProtocolBase64(await signAccountMlDsa65(
                    createAccountPqPossessionSigningInput(binding), mlDsaSeed, randomBytes), 'base64url'),
            }, expected);
            if (!admitted) throw new Error('Expected the signed recipient binding to verify');
            return projectVerifiedOtherResourceRecipientV1(admitted.binding).bindingFingerprint;
        };
        const fingerprint = await admit(18);
        const nextFingerprint = await admit(19);
        const base = { sessionEncryptionMode: "e2ee", hasExistingEnvelope: false } as const;
        const input = { v: 1, encryptedDataKey, recipientContentPublicKeyFingerprint: fingerprint };
        expect(admitDirectSessionRecipientEnvelope({ ...base, input, verifiedOtherRecipientFingerprint: fingerprint }))
            .toEqual({ outcome: "write", encryptedDataKey, suite: "other", recipientContentPublicKeyFingerprint: fingerprint });
        expect(admitDirectSessionRecipientEnvelope({ ...base, input, verifiedOtherRecipientFingerprint: nextFingerprint }))
            .toEqual({ outcome: "rejected", error: "recipient_changed" });
        expect(admitDirectSessionRecipientEnvelope({ ...base, input, recipientReadiness: ready }))
            .toEqual({ outcome: "rejected", error: "recipient_key_unavailable" });
        expect(admitDirectSessionRecipientEnvelope({ ...base, input: { v: 1, encryptedDataKey: validEnvelopeB64 },
            verifiedOtherRecipientFingerprint: fingerprint })).toEqual({ outcome: "rejected", error: "invalid_request" });
    });

    describe("Plain Session", () => {
        it("requires nothing and writes nothing", () => {
            expect(admitDirectSessionRecipientEnvelope({
                sessionEncryptionMode: "plain",
                recipientReadiness: notReady("plain_account"),
                hasExistingEnvelope: false,
                input: undefined,
            })).toEqual({ outcome: "not_required" });
        });

        it("rejects supplied recipient material instead of ignoring it", () => {
            expect(admitDirectSessionRecipientEnvelope({
                sessionEncryptionMode: "plain",
                recipientReadiness: notReady("plain_account"),
                hasExistingEnvelope: false,
                input: { v: 1, encryptedDataKey: validEnvelopeB64 },
            })).toEqual({ outcome: "rejected", error: "data_key_not_required" });
        });
    });

    describe("E2EE Session with an envelope-ready recipient", () => {
        it("admits one canonical envelope for the tuple write", () => {
            expect(admitDirectSessionRecipientEnvelope({
                sessionEncryptionMode: "e2ee",
                recipientReadiness: ready,
                hasExistingEnvelope: false,
                input: { v: 1, encryptedDataKey: validEnvelopeB64 },
            })).toEqual({ outcome: "write", encryptedDataKey: validEnvelopeB64 });
        });

        it("rejects structurally impossible material as a malformed request", () => {
            for (const input of [
                { v: 1, encryptedDataKey: encodeBase64(new Uint8Array(SESSION_DATA_KEY_ENVELOPE_BYTES_V1 - 1)) },
                { v: 1, encryptedDataKey: encodeBase64(new Uint8Array(SESSION_DATA_KEY_ENVELOPE_BYTES_V1).fill(9)) },
                { v: 1, encryptedDataKey: "" },
                { v: 2, encryptedDataKey: validEnvelopeB64 },
                { encryptedDataKey: validEnvelopeB64 },
                { v: 1, encryptedDataKey: validEnvelopeB64, recipientAccountId: "account-1" },
                validEnvelopeB64,
                null,
            ]) {
                expect(admitDirectSessionRecipientEnvelope({
                    sessionEncryptionMode: "e2ee",
                    recipientReadiness: ready,
                    hasExistingEnvelope: false,
                    input,
                })).toEqual({ outcome: "rejected", error: "invalid_request" });
            }
        });

        it("reuses an existing tuple rather than demanding a needless rewrap", () => {
            expect(admitDirectSessionRecipientEnvelope({
                sessionEncryptionMode: "e2ee",
                recipientReadiness: ready,
                hasExistingEnvelope: true,
                input: undefined,
            })).toEqual({ outcome: "reuse_existing" });
        });

        it("names the omitted envelope distinctly from a malformed one", () => {
            expect(admitDirectSessionRecipientEnvelope({
                sessionEncryptionMode: "e2ee",
                recipientReadiness: ready,
                hasExistingEnvelope: false,
                input: undefined,
            })).toEqual({ outcome: "rejected", error: "recipient_envelope_required" });
        });

        it("replaces an existing tuple when the caller does supply fresh material", () => {
            expect(admitDirectSessionRecipientEnvelope({
                sessionEncryptionMode: "e2ee",
                recipientReadiness: ready,
                hasExistingEnvelope: true,
                input: { v: 1, encryptedDataKey: validEnvelopeB64 },
            })).toEqual({ outcome: "write", encryptedDataKey: validEnvelopeB64 });
        });

    });

    describe("E2EE Session with an unavailable recipient", () => {
        it("lets the grant commit with truthful pending access and no fabricated tuple", () => {
            for (const reason of ["plain_account", "encryption_setup_required", "encryption_inconsistent"] as const) {
                expect(admitDirectSessionRecipientEnvelope({
                    sessionEncryptionMode: "e2ee",
                    recipientReadiness: notReady(reason),
                    hasExistingEnvelope: false,
                    input: undefined,
                })).toEqual({ outcome: "grant_without_envelope", reason });
            }
        });

        // An existing tuple is left exactly as it is: this decision never
        // deletes recipient material, and revocation cleanup is not this owner.
        it("still commits without touching an existing tuple", () => {
            expect(admitDirectSessionRecipientEnvelope({
                sessionEncryptionMode: "e2ee",
                recipientReadiness: notReady("encryption_setup_required"),
                hasExistingEnvelope: true,
                input: undefined,
            })).toEqual({ outcome: "grant_without_envelope", reason: "encryption_setup_required" });
        });

        it("rejects supplied material the recipient could not possibly open", () => {
            expect(admitDirectSessionRecipientEnvelope({
                sessionEncryptionMode: "e2ee",
                recipientReadiness: notReady("encryption_setup_required"),
                hasExistingEnvelope: false,
                    input: { v: 1, encryptedDataKey: validEnvelopeB64 },
            })).toEqual({ outcome: "rejected", error: "recipient_key_unavailable" });
        });
    });
});

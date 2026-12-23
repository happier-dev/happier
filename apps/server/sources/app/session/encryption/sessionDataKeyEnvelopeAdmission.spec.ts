import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { encodeBase64 } from "privacy-kit";
import { SESSION_DATA_KEY_ENVELOPE_BYTES_V1 } from "@happier-dev/protocol";
import { ENCRYPTED_DATA_KEY_ENVELOPE_SUITES, ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput, verifyAccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { encodeBase64 as encodeProtocolBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import tweetnacl from 'tweetnacl';

import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import type { Tx } from "@/storage/inTx";
import { admitPreparedSessionGrantEnvelope, prepareAdmittedSessionGrantRecipientInTx } from "./sessionDataKeyEnvelopeAdmission";

// The Account delegate is a database boundary. Reuse the real Prisma sentinels
// without starting a database for this deterministic recipient projection.
vi.mock(import("@/storage/prisma"), async importOriginal => {
    const actual = await importOriginal();
    return { ...actual, getActivePrismaRuntime: () => actual.prismaRuntime };
});

describe("prepareAdmittedSessionGrantRecipientInTx", () => {
    it("reports setup required for an admitted recipient with a signed classical key", async () => {
        vi.stubEnv("HAPPIER_SERVER_IDENTITY_ID", "srv_session_share");
        try {
            const recipient = {
                ...createSignedAccountContentBinding(),
                id: "waiting-recipient",
                encryptionMode: "e2ee",
                status: "active",
                pqSigningPublicKey: null,
                xWingContentPublicKey: null,
                pqEnrollmentIncumbentSignature: null,
                pqEnrollmentPossessionSignature: null,
                pqEnrollmentPredecessorInstallations: null,
                pqRecoveryRotationProofV1: null,
            };
            const tx = { account: { findMany: async () => [recipient] } } as unknown as Tx;
            await expect(prepareAdmittedSessionGrantRecipientInTx(tx, recipient.id)).resolves.toEqual({
                kind: "unavailable", recipientAccountId: recipient.id, reason: "encryption_setup_required",
            });
        } finally {
            vi.unstubAllEnvs();
        }
    });
});

/** Structurally canonical: exact length and the v1 version byte. */
const validEnvelopeB64 = encodeBase64(new Uint8Array(SESSION_DATA_KEY_ENVELOPE_BYTES_V1));
const waiting = { status: "unavailable", reason: "encryption_setup_required" } as const;

describe("admitPreparedSessionGrantEnvelope", () => {
    it("rejects a stale OTHER after X-Wing rotation using the previously prepared binding", async () => {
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
            return { status: "available", value: { recipientEd25519Pk: expected.ed25519Pk,
                signedXWingRecipient: admitted, recipient: projectVerifiedOtherResourceRecipientV1(admitted.binding) } } as const;
        };
        const recipient = await admit(18);
        const rotated = await admit(19);
        const fingerprint = recipient.value.recipient.bindingFingerprint;
        const input = { v: 1, encryptedDataKey, recipientContentPublicKeyFingerprint: fingerprint };
        expect(admitPreparedSessionGrantEnvelope(recipient, input))
            .toEqual({ outcome: "write", encryptedDataKey, suite: "other", recipientContentPublicKeyFingerprint: fingerprint });
        expect(admitPreparedSessionGrantEnvelope(rotated, input))
            .toEqual({ outcome: "rejected", error: "recipient_changed" });
        expect(admitPreparedSessionGrantEnvelope(waiting, input))
            .toEqual({ outcome: "rejected", error: "recipient_key_unavailable" });
        expect(admitPreparedSessionGrantEnvelope(recipient, { v: 1, encryptedDataKey: validEnvelopeB64 }))
            .toEqual({ outcome: "rejected", error: "invalid_request" });
        expect(admitPreparedSessionGrantEnvelope(recipient, undefined))
            .toEqual({ outcome: "rejected", error: "recipient_envelope_required" });
    });

    it("preserves the typed reason when the unavailable recipient's key is omitted", () => {
        for (const reason of ["plain_account", "encryption_setup_required", "encryption_inconsistent"] as const) {
            expect(admitPreparedSessionGrantEnvelope({ status: "unavailable", reason }, undefined))
                .toEqual({ outcome: "grant_without_envelope", reason });
        }
    });

    it("distinguishes malformed supplied material from an unavailable binding", () => {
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
            expect(admitPreparedSessionGrantEnvelope(waiting, input)).toEqual({ outcome: "rejected", error: "invalid_request" });
        }
        expect(admitPreparedSessionGrantEnvelope(waiting, { v: 1, encryptedDataKey: validEnvelopeB64 }))
            .toEqual({ outcome: "rejected", error: "recipient_key_unavailable" });
    });
});

import { decodeBase64 } from "privacy-kit";
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { PrepareSessionGrantRecipientResponseV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { readAccountResourceRecipientAdmissionsInTx, type CurrentAccountResourceRecipient,
    type VerifiedAccountContentKeyBinding } from "@/app/encryption/accountContentKeyAdmission";
import { readClassicalRecipientsForEnvelopeWriteBatchInTx } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { SessionRecipientEnvelopeInputV1Schema, type SessionDataKeyEnvelopeErrorCodeV1 } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import type { Tx } from "@/storage/inTx";
import { readExplicitResourceRecipientAccountsInTx, readResourceRecipientEnvelopeRejectionV1 } from "@/app/encryption/savedSecretRecipientEnvelopeCensus";

import type {
    AccountRecipientEnvelopeReadiness,
    AccountRecipientEnvelopeUnavailableReason,
} from "@/app/encryption/accountRecipientEnvelopeReadiness";

type SessionGrantRecipient =
    | Readonly<{ kind: "other"; value: CurrentAccountResourceRecipient }>
    | Readonly<{ kind: "legacy"; binding: VerifiedAccountContentKeyBinding; signingPublicKey: string }>
    | Readonly<{ kind: "unavailable"; reason: AccountRecipientEnvelopeUnavailableReason }>;

/** Select the recipient arm after access admission. A malformed signed binding cannot fall back. */
export async function readSessionGrantRecipientsInTx(tx: Tx, accountIds: readonly string[]): Promise<ReadonlyMap<string, SessionGrantRecipient>> {
    const signed = await readAccountResourceRecipientAdmissionsInTx(tx, accountIds);
    const classicalIds = accountIds.filter(accountId => {
        const recipient = signed.get(accountId);
        return !recipient || (recipient.status === "unavailable" && recipient.reason === "encryption_setup_required");
    });
    const classical = await readClassicalRecipientsForEnvelopeWriteBatchInTx(tx, classicalIds);
    const recipients = new Map<string, SessionGrantRecipient>();
    for (const accountId of accountIds) {
        const recipient = signed.get(accountId);
        if (recipient?.status === "available") {
            recipients.set(accountId, { kind: "other", value: recipient.value });
            continue;
        }
        const legacy = classical.get(accountId);
        if (recipient?.reason === "encryption_setup_required" && legacy?.status === "available" && legacy.signingPublicKey) {
            recipients.set(accountId, { kind: "legacy", binding: legacy.binding, signingPublicKey: legacy.signingPublicKey });
            continue;
        }
        const reason = legacy?.status === "unavailable" ? legacy.reason : recipient?.reason ?? "encryption_inconsistent";
        recipients.set(accountId, { kind: "unavailable", reason });
    }
    return recipients;
}

export async function prepareAdmittedSessionGrantRecipientInTx(tx: Tx, accountId: string): Promise<PrepareSessionGrantRecipientResponseV1> {
    const recipient = (await readSessionGrantRecipientsInTx(tx, [accountId])).get(accountId);
    if (recipient?.kind === "other") return { kind: "other", recipientAccountId: accountId,
        recipientEd25519Pk: recipient.value.recipientEd25519Pk, pqEnrollment: recipient.value.signedXWingRecipient };
    if (recipient?.kind === "legacy") return { kind: "legacy", recipientAccountId: accountId,
        recipientEd25519Pk: Buffer.from(recipient.signingPublicKey, "hex").toString("base64url"),
        contentPublicKey: encodeBase64(recipient.binding.contentPublicKey, "base64"),
        contentPublicKeySig: encodeBase64(recipient.binding.contentPublicKeySignature, "base64") };
    return { kind: "unavailable", recipientAccountId: accountId, reason: recipient?.reason ?? "encryption_inconsistent" };
}

export function admitPreparedSessionGrantEnvelope(
    recipient: SessionGrantRecipient | undefined,
    input: unknown,
    hasExistingEnvelope: boolean,
): DirectSessionRecipientEnvelopeAdmission {
    const params = { sessionEncryptionMode: "e2ee", hasExistingEnvelope, input } as const;
    if (recipient?.kind === "other") return admitDirectSessionRecipientEnvelope({ ...params,
        verifiedOtherRecipientFingerprint: recipient.value.recipient.bindingFingerprint });
    return admitDirectSessionRecipientEnvelope({ ...params, recipientReadiness: recipient?.kind === "legacy"
        ? { status: "available", binding: recipient.binding }
        : { status: "unavailable", reason: recipient?.reason ?? "encryption_inconsistent" } });
}

/**
 * What a direct access grant should do about the recipient's Session data key.
 *
 * Every outcome is an instruction to the surrounding grant transaction, never an
 * authorization: the caller has already proved actor authority and recipient
 * eligibility before asking. `grant_without_envelope` is a successful grant that
 * truthfully leaves the recipient in setup/repair, not a silent failure, and it
 * never fabricates a placeholder tuple.
 */
export type DirectSessionRecipientEnvelopeAdmission =
    | Readonly<{ outcome: "not_required" }>
    | Readonly<{ outcome: "write"; encryptedDataKey: string; suite?: undefined; recipientContentPublicKeyFingerprint?: undefined }>
    | Readonly<{ outcome: "write"; encryptedDataKey: string; suite: "other"; recipientContentPublicKeyFingerprint: string }>
    | Readonly<{ outcome: "reuse_existing" }>
    | Readonly<{ outcome: "grant_without_envelope"; reason: AccountRecipientEnvelopeUnavailableReason }>
    | Readonly<{ outcome: "rejected"; error: DirectSessionRecipientEnvelopeError }>;

export type DirectSessionRecipientEnvelopeError = Extract<
    SessionDataKeyEnvelopeErrorCodeV1,
    "invalid_request" | "data_key_not_required" | "recipient_envelope_required" | "recipient_key_unavailable" | "recipient_changed"
>;

export type DirectSessionRecipientEnvelopeAdmissionParams = Readonly<{
    sessionEncryptionMode: "e2ee" | "plain";
    /** A structurally valid canonical tuple already exists for this recipient. */
    hasExistingEnvelope: boolean;
    /** The optional request field, still unparsed. Only `undefined` means omitted. */
    input: unknown;
}> & (
    | Readonly<{ recipientReadiness: AccountRecipientEnvelopeReadiness; verifiedOtherRecipientFingerprint?: undefined }>
    | Readonly<{ recipientReadiness?: never; verifiedOtherRecipientFingerprint: string | null }>
);

/**
 * Decides the envelope half of one direct access grant.
 *
 * The three questions are answered in the order that keeps each answer truthful.
 * A Plain Session answers first, because recipient cryptography is meaningless
 * there and an explicit `data_key_not_required` is more useful than pretending
 * the supplied material was merely malformed. Omission is then separated from
 * malformed material so the client can tell "you forgot to seal a key" from
 * "what you sent is not a key". Recipient readiness decides last for supplied
 * material, because material sealed for an Account that cannot open anything is
 * rejected rather than stored as undeliverable bytes.
 *
 * The server cannot authenticate a sealed box, so admission here is structural
 * plus current readiness; whether the recipient can actually open the envelope
 * is proved by the recipient, not asserted by this decision.
 */
export function admitDirectSessionRecipientEnvelope(
    params: DirectSessionRecipientEnvelopeAdmissionParams,
): DirectSessionRecipientEnvelopeAdmission {
    const supplied = params.input !== undefined;

    if (params.sessionEncryptionMode === "plain") {
        return supplied
            ? { outcome: "rejected", error: "data_key_not_required" }
            : { outcome: "not_required" };
    }

    if (!supplied) {
        // Protected regrants require a fresh wrap even when a stored tuple exists.
        if (params.verifiedOtherRecipientFingerprint !== undefined) {
            return { outcome: "rejected", error: params.verifiedOtherRecipientFingerprint === null
                ? "recipient_key_unavailable" : "recipient_envelope_required" };
        }
        if (params.recipientReadiness.status === "unavailable") {
            return { outcome: "grant_without_envelope", reason: params.recipientReadiness.reason };
        }
        return params.hasExistingEnvelope
            ? { outcome: "reuse_existing" }
            : { outcome: "rejected", error: "recipient_envelope_required" };
    }

    const parsed = SessionRecipientEnvelopeInputV1Schema.safeParse(params.input);
    if (!parsed.success) return { outcome: "rejected", error: "invalid_request" };
    const { encryptedDataKey } = parsed.data;
    const tag = readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(encryptedDataKey));
    if ("recipientContentPublicKeyFingerprint" in parsed.data) {
        if (tag !== ENCRYPTED_DATA_KEY_OTHER_TAG) return { outcome: "rejected", error: "invalid_request" };
        const currentFingerprint = params.verifiedOtherRecipientFingerprint;
        if (!currentFingerprint) return { outcome: "rejected", error: "recipient_key_unavailable" };
        if (currentFingerprint !== parsed.data.recipientContentPublicKeyFingerprint) {
            return { outcome: "rejected", error: "recipient_changed" };
        }
        return { outcome: "write", encryptedDataKey, suite: "other",
            recipientContentPublicKeyFingerprint: currentFingerprint };
    }
    if (tag !== ENCRYPTED_DATA_KEY_LEGACY_TAG || params.verifiedOtherRecipientFingerprint !== undefined) {
        return { outcome: "rejected", error: "invalid_request" };
    }
    if (params.recipientReadiness?.status !== "available") {
        return { outcome: "rejected", error: "recipient_key_unavailable" };
    }
    return { outcome: "write", encryptedDataKey };
}


/** Both bounded fanout routes recheck the same signed Account recipient under their publication locks. */
export async function readSessionFanoutRecipientRejectionInTx(tx: Tx, entries: readonly Readonly<{
    recipientAccountId: string; encryptedDataKey: Uint8Array; recipientContentPublicKeyFingerprint?: string;
}>[]): Promise<"invalid_request" | "recipient_changed" | "recipient_key_unavailable" | null> {
    const accounts = await readExplicitResourceRecipientAccountsInTx(tx, entries.map(entry => entry.recipientAccountId));
    const recipientsById = new Map(accounts.map(account => [account.id, account]));
    for (const entry of entries) {
        if (!entry.recipientContentPublicKeyFingerprint) return "invalid_request";
        const rejection = readResourceRecipientEnvelopeRejectionV1({ recipientsById, envelopes: [{
            accountId: entry.recipientAccountId,
            encryptedDataKey: entry.encryptedDataKey,
            recipientContentPublicKeyFingerprint: entry.recipientContentPublicKeyFingerprint,
        }] });
        if (rejection === "key_unavailable") return "recipient_key_unavailable";
        if (rejection === "fingerprint_mismatch" || rejection === "unknown_recipient") return "recipient_changed";
        if (rejection) return "invalid_request";
    }
    return null;
}

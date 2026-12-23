import type { PrepareSessionGrantRecipientResponseV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { SessionRecipientEnvelopeInputV1Schema, type SessionDataKeyEnvelopeErrorCodeV1 } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { readAccountResourceRecipientAdmissionsInTx, type AccountResourceRecipientAdmission } from "@/app/encryption/accountContentKeyAdmission";
import {
    readClassicalRecipientsForEnvelopeWriteBatchInTx,
    type AccountRecipientEnvelopeUnavailableReason,
} from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { readExplicitResourceRecipientAccountsInTx, readResourceRecipientEnvelopeRejectionV1 } from "@/app/encryption/savedSecretRecipientEnvelopeCensus";
import type { Tx } from "@/storage/inTx";

/** Select the current recipient after Session access admission. */
export async function readSessionGrantRecipientsInTx(
    tx: Tx, accountIds: readonly string[],
): Promise<ReadonlyMap<string, AccountResourceRecipientAdmission>> {
    const recipients = new Map(await readAccountResourceRecipientAdmissionsInTx(tx, accountIds));
    // The signed reader omits Plain Accounts and cannot resolve Accounts without a Home identity.
    const unclassifiedIds = accountIds.filter(accountId => !recipients.has(accountId));
    const unclassified = await readClassicalRecipientsForEnvelopeWriteBatchInTx(tx, unclassifiedIds);
    for (const accountId of unclassifiedIds) {
        const readiness = unclassified.get(accountId);
        const reason = readiness?.status === "unavailable" ? readiness.reason : "encryption_inconsistent";
        recipients.set(accountId, { status: "unavailable", reason });
    }
    return recipients;
}

export async function prepareAdmittedSessionGrantRecipientInTx(tx: Tx, accountId: string): Promise<PrepareSessionGrantRecipientResponseV1> {
    const recipient = (await readSessionGrantRecipientsInTx(tx, [accountId])).get(accountId);
    if (recipient?.status === "available") return { kind: "other", recipientAccountId: accountId,
        recipientEd25519Pk: recipient.value.recipientEd25519Pk, pqEnrollment: recipient.value.signedXWingRecipient };
    return { kind: "unavailable", recipientAccountId: accountId, reason: recipient?.reason ?? "encryption_inconsistent" };
}

export type DirectSessionRecipientEnvelopeAdmission =
    | Readonly<{ outcome: "write"; encryptedDataKey: string; suite: "other"; recipientContentPublicKeyFingerprint: string }>
    | Readonly<{ outcome: "grant_without_envelope"; reason: AccountRecipientEnvelopeUnavailableReason }>
    | Readonly<{ outcome: "rejected"; error: DirectSessionRecipientEnvelopeError }>;

export type DirectSessionRecipientEnvelopeError = Extract<
    SessionDataKeyEnvelopeErrorCodeV1,
    "invalid_request" | "data_key_not_required" | "recipient_envelope_required" | "recipient_key_unavailable" | "recipient_changed"
>;

/** Decide the envelope write for an already admitted protected Session grant. */
export function admitPreparedSessionGrantEnvelope(
    recipient: AccountResourceRecipientAdmission | undefined,
    input: unknown,
): DirectSessionRecipientEnvelopeAdmission {
    if (input === undefined) {
        if (recipient?.status === "available") return { outcome: "rejected", error: "recipient_envelope_required" };
        return { outcome: "grant_without_envelope", reason: recipient?.reason ?? "encryption_inconsistent" };
    }

    const parsed = SessionRecipientEnvelopeInputV1Schema.safeParse(input);
    if (!parsed.success) return { outcome: "rejected", error: "invalid_request" };
    if (recipient?.status !== "available") return { outcome: "rejected", error: "recipient_key_unavailable" };
    if (!("recipientContentPublicKeyFingerprint" in parsed.data)) return { outcome: "rejected", error: "invalid_request" };

    const currentFingerprint = recipient.value.recipient.bindingFingerprint;
    if (currentFingerprint !== parsed.data.recipientContentPublicKeyFingerprint) {
        return { outcome: "rejected", error: "recipient_changed" };
    }
    return { outcome: "write", encryptedDataKey: parsed.data.encryptedDataKey, suite: "other",
        recipientContentPublicKeyFingerprint: currentFingerprint };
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

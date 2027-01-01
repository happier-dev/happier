import type { PluginWebhookBrokerSealedContentV2 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { StoredPluginWebhookDeliveryContentV1Schema, serializePluginWebhookDeliveryContentV1, type PluginWebhookDeliveryContentV1, type StoredPluginWebhookDeliveryContentV1 } from '@happier-dev/protocol/plugins/webhooks/deliveryV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import type { AccountEncryptionCurrentness } from "@/app/encryption/accountContentKeyAdmission";
import type { AccountRecipientEnvelopeUnavailableReason, AccountSealRecipient } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { accountSealRecipientFingerprint, sealContentForAccountRecipient } from "@/app/encryption/sealToAccountRecipient";

export type PluginWebhookStoredEnvelopeReadyV1 = Readonly<{
    ok: true;
    envelope: StoredPluginWebhookDeliveryContentV1;
    payloadBytes: number;
    encryption: Readonly<{
        mode: "plain" | "e2ee";
        /** The exact key the envelope targets (classical, or the current PQ key); the admission fence rechecks it. */
        contentKeyFingerprint: string | null;
    }>;
}>;

export type PluginWebhookStoredEnvelopeResultV1 =
    | PluginWebhookStoredEnvelopeReadyV1
    | Readonly<{
        ok: false;
        code: "accountEncryptionInconsistent";
        reason: AccountRecipientEnvelopeUnavailableReason;
    }>;

export type PluginWebhookStoredEnvelopeAccountValidationResultV1 =
    | Readonly<{
        ok: true;
        envelope: StoredPluginWebhookDeliveryContentV1;
    }>
    | Readonly<{
        ok: false;
        code: "invalid_stored_envelope";
    }>
    | Readonly<{
        ok: false;
        code: "account_encryption_mismatch";
    }>;

/**
 * Account currentness is derived and fenced by the caller from the persisted
 * Account row. A delivery envelope must use that same persisted mode before
 * it can cross the claim boundary.
 */
export function validatePluginWebhookStoredEnvelopeForAccountCurrentnessV1(
    params: Readonly<{
        currentness: Pick<AccountEncryptionCurrentness, "encryptionMode">;
        envelope: unknown;
    }>,
): PluginWebhookStoredEnvelopeAccountValidationResultV1 {
    const parsed = StoredPluginWebhookDeliveryContentV1Schema.safeParse(
        params.envelope,
    );
    if (!parsed.success) {
        return { ok: false, code: "invalid_stored_envelope" };
    }
    // An e2ee delivery admitted before a recovery rotation stays a classical BOX bundle; later ones are PQ-sealed.
    if ((params.currentness.encryptionMode === "plain") !== (parsed.data.t === "plain")) {
        return { ok: false, code: "account_encryption_mismatch" };
    }
    return { ok: true, envelope: parsed.data };
}

/** Seal one delivery to the recipient that every computer of the Account can open (`readAccountSealRecipientInTx`, `untilComputersReady`). */
export async function createPluginWebhookStoredEnvelopeV1(params: Readonly<{
    recipient: AccountSealRecipient;
    content: PluginWebhookDeliveryContentV1 | PluginWebhookBrokerSealedContentV2;
}>): Promise<PluginWebhookStoredEnvelopeResultV1> {
    const { recipient, content } = params;
    if (recipient.kind === "unavailable") {
        return { ok: false, code: "accountEncryptionInconsistent", reason: recipient.reason };
    }
    let envelope: StoredPluginWebhookDeliveryContentV1;
    if (recipient.kind === "plain") {
        if (content.v !== 1) throw new TypeError("Broker Workflow delivery requires an encrypted Account");
        envelope = { t: "plain", v: content };
    } else {
        const sealed = await sealContentForAccountRecipient({
            recipient, purpose: "webhook-delivery",
            plaintext: content.v === 1 ? serializePluginWebhookDeliveryContentV1(content)
                : new TextEncoder().encode(createCanonicalJsonSigningInput(content)),
        });
        envelope = { t: recipient.kind === "legacy" ? "encrypted" : "encrypted-other", c: encodeBase64(sealed, "base64") };
    }

    const validated = StoredPluginWebhookDeliveryContentV1Schema.parse(envelope);
    return {
        ok: true,
        envelope: validated,
        payloadBytes: Buffer.byteLength(createCanonicalJsonSigningInput(validated), "utf8"),
        encryption: recipient.kind === "plain"
            ? { mode: "plain", contentKeyFingerprint: null }
            : { mode: "e2ee", contentKeyFingerprint: accountSealRecipientFingerprint(recipient) },
    };
}

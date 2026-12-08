import { randomBytes as nodeRandomBytes } from "node:crypto";

import { sealBoxBundle } from "@happier-dev/protocol/crypto/boxBundle";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import type { EncryptedDataKeyPurpose } from "@happier-dev/protocol/crypto/keyDerivation";
import { sealXWingBoxV1, type XWingBoxPurpose } from "@happier-dev/protocol/crypto/xWingBoxV1";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";

import type { AccountSealRecipient } from "./accountRecipientEnvelopeReadiness";

/** A recipient the Home can seal to, as admitted by `readAccountSealRecipientInTx`. */
export type SealableAccountRecipient = Extract<AccountSealRecipient, { kind: "legacy" | "other" }>;

const randomBytes = (length: number) => new Uint8Array(nodeRandomBytes(length));

async function loadKem() {
    // The PQ provider loads only when a Home-written seal actually targets OTHER.
    const { loadXWingDraft11 } = await import("@happier-dev/protocol/crypto/xWingDraft11");
    return await loadXWingDraft11();
}

/** The fingerprint of the exact key the sealed bytes target, for the caller's under-fence recheck. */
export function accountSealRecipientFingerprint(recipient: SealableAccountRecipient): string {
    return recipient.kind === "legacy"
        ? recipient.binding.contentPublicKeyFingerprint
        : computeContentPublicKeyFingerprint(recipient.recipient.publicKey);
}

/** Wrap a resource data key for the admitted recipient: LEGACY to the current classical key, OTHER to the current X-Wing key. */
export async function sealDataKeyForAccountRecipient(params: Readonly<{
    recipient: SealableAccountRecipient;
    purpose: Exclude<EncryptedDataKeyPurpose, "transfer-key">;
    dataKey: Uint8Array;
}>): Promise<Uint8Array<ArrayBuffer>> {
    const { recipient, purpose, dataKey } = params;
    return recipient.kind === "legacy"
        ? sealEncryptedDataKeyEnvelopeV1({ suite: "legacy", purpose, dataKey,
            recipientPublicKey: recipient.binding.contentPublicKey, randomBytes })
        : sealEncryptedDataKeyEnvelopeV1({ suite: "other", purpose, dataKey,
            recipientPublicKey: recipient.recipient.publicKey, kem: await loadKem(), randomBytes });
}

/** Seal opaque content for the admitted recipient: a BOX bundle to the classical key, or an X-Wing box. */
export async function sealContentForAccountRecipient(params: Readonly<{
    recipient: SealableAccountRecipient;
    purpose: XWingBoxPurpose;
    plaintext: Uint8Array;
}>): Promise<Uint8Array> {
    const { recipient, purpose, plaintext } = params;
    return recipient.kind === "legacy"
        ? sealBoxBundle({ plaintext, recipientPublicKey: recipient.binding.contentPublicKey, randomBytes })
        : sealXWingBoxV1({ plaintext, purpose, context: new Uint8Array(0),
            recipientPublicKey: recipient.recipient.publicKey, kem: await loadKem(), randomBytes });
}

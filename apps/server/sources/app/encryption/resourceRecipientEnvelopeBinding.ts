import {
    readEncryptedDataKeyEnvelopeV1Tag,
    type EncryptedDataKeyEnvelopeTag,
} from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1";

/** Compare a stored or submitted envelope against an already admitted binding. */
export function readResourceRecipientEnvelopeBindingRejectionV1(
    envelope: Readonly<{ encryptedDataKey: Uint8Array; recipientContentPublicKeyFingerprint: string | null }>,
    binding: Readonly<{ tag: EncryptedDataKeyEnvelopeTag; fingerprint: string }>,
): "fingerprint_mismatch" | "malformed_envelope" | null {
    if (binding.fingerprint !== envelope.recipientContentPublicKeyFingerprint) return "fingerprint_mismatch";
    return readEncryptedDataKeyEnvelopeV1Tag(envelope.encryptedDataKey) === binding.tag ? null : "malformed_envelope";
}

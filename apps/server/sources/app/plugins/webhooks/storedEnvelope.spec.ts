import {
    signAccountContentKeyBindingV1,
    decodeBase64,
    openBoxBundle,
    serializeStoredPluginWebhookDeliveryContentV1,
} from "@happier-dev/protocol";
import tweetnacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import { openXWingBoxV1 } from "@happier-dev/protocol/crypto/xWingBoxV1";
import { createXWingDraft11Recipient, loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";

import { deriveAccountRecipientEnvelopeReadinessFromRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";

import { createPluginWebhookStoredEnvelopeV1 } from "./storedEnvelope";

const content = {
    v: 1,
    receivedAtMs: 1_700_000_000_000,
    contentType: "application/json",
    headers: [{ name: "x-github-event", value: "issues" }],
    rawBodyBytes: 2,
    rawBodyBase64: "e30=",
    verified: {
        verifier: "github_hmac_sha256_v1",
        providerDeliveryId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        eventType: "issues",
        credentialVersionId: "wh_cred_1",
    },
} as const;

function e2eeAccount() {
    const signing = tweetnacl.sign.keyPair();
    const contentKey = tweetnacl.box.keyPair();
    const signature = signAccountContentKeyBindingV1({
        accountSigningSecretKey: signing.secretKey,
        contentPublicKey: contentKey.publicKey,
    });
    return {
        row: {
            publicKey: Buffer.from(signing.publicKey).toString("hex"),
            encryptionMode: "e2ee",
            contentPublicKey: contentKey.publicKey,
            contentPublicKeySig: signature,
        },
        contentKey,
    };
}

function legacyRecipient(account: ReturnType<typeof e2eeAccount>) {
    const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(account.row);
    if (readiness.status !== "available") throw new Error("Expected a ready classical binding");
    return { kind: "legacy", binding: readiness.binding } as const;
}

describe("createPluginWebhookStoredEnvelopeV1", () => {
    it("stores explicit plain content for a plain Account", async () => {
        const result = await createPluginWebhookStoredEnvelopeV1({ recipient: { kind: "plain" }, content });
        expect(result).toMatchObject({
            ok: true,
            encryption: { mode: "plain", contentKeyFingerprint: null },
        });
        if (!result.ok) return;
        const { envelope } = result;
        expect(envelope).toEqual({ t: "plain", v: content });
        expect(result.payloadBytes).toBe(serializeStoredPluginWebhookDeliveryContentV1(envelope).byteLength);
    });

    it("seals canonical content to the verified classical Account content key before the write switch", async () => {
        const account = e2eeAccount();
        const result = await createPluginWebhookStoredEnvelopeV1({ recipient: legacyRecipient(account), content });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const { envelope } = result;
        expect(envelope.t).toBe("encrypted");
        if (envelope.t !== "encrypted") return;
        expect(result.payloadBytes).toBe(serializeStoredPluginWebhookDeliveryContentV1(envelope).byteLength);
        expect(result.encryption).toMatchObject({
            mode: "e2ee",
            contentKeyFingerprint: expect.stringMatching(/^content-public-key-sha256:[0-9a-f]{64}$/u),
        });
        const opened = openBoxBundle({
            bundle: decodeBase64(envelope.c, "base64"),
            recipientSecretKeyOrSeed: account.contentKey.secretKey,
        });
        expect(opened).not.toBeNull();
        expect(JSON.parse(new TextDecoder().decode(opened!))).toEqual(content);
    });

    it("seals to the current PQ Account key once the Account writes current formats", async () => {
        const kem = await loadXWingDraft11();
        const current = await createXWingDraft11Recipient(new Uint8Array(32).fill(7));
        const recipient = { kind: "other", recipient: { recipientAccountId: "acct", publicKey: current.publicKey, bindingFingerprint: "b" } } as const;
        const result = await createPluginWebhookStoredEnvelopeV1({ recipient, content });
        if (!result.ok || result.envelope.t !== "encrypted-other") throw new Error("Expected a PQ-sealed envelope");
        expect(result.encryption.contentKeyFingerprint).toBe(computeContentPublicKeyFingerprint(current.publicKey));
        const opened = openXWingBoxV1({ envelope: decodeBase64(result.envelope.c, "base64"), recipient: current,
            purpose: "webhook-delivery", context: new Uint8Array(0), kem });
        expect(JSON.parse(new TextDecoder().decode(opened!))).toEqual(content);
    });

    it("fails closed when the Account has no admitted recipient", async () => {
        const result = await createPluginWebhookStoredEnvelopeV1({
            recipient: { kind: "unavailable", reason: "encryption_setup_required" }, content });
        expect(result).toEqual({ ok: false, code: "accountEncryptionInconsistent", reason: "encryption_setup_required" });
    });
});

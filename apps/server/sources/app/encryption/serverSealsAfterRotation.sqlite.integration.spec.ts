import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AccountNoticeArtifactBodyV1Schema } from "@happier-dev/protocol/activity/usageNoticeArtifactV1";
import { decodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { openBoxBundle } from "@happier-dev/protocol/crypto/boxBundle";
import { openEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { openXWingBoxV1 } from "@happier-dev/protocol/crypto/xWingBoxV1";
import { loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { PluginWebhookDeliveryContentV1Schema } from "@happier-dev/protocol/plugins/webhooks/deliveryV1";

import { writeAccountNotice } from "@/app/activity/writeAccountNotice";
import { createPluginWebhookStoredEnvelopeV1 } from "@/app/plugins/webhooks/storedEnvelope";
import { readAccountSealRecipientInTx } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqliteTransactionModes } from "@/testkit/observeSqliteRequests";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";

vi.mock("@happier-dev/protocol/crypto/pqcWriterActivation", () => ({ pqcWriterActivationEnabled: true }));

/** Ruling 4 (PQC round 4): after an Account rotates, nothing the Home seals reaches the retired key. */
describe("Home-written seals after Account recovery key rotation", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-server-seals-rotation-", initAuth: true, initEncrypt: true, env: {
            HAPPIER_SERVER_IDENTITY_ID: "srv_server_seals_rotation",
        } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it("delivers an Account notice that only the current Account key opens", async () => {
        const rotated = await createRotatedE2eeAccount({ seed: 41 });
        const body = AccountNoticeArtifactBodyV1Schema.parse({ v: 1, source: { kind: "host", topic: "account_sign_in" },
            type: "update", resolved: false, signInId: "sign-in-after-rotation" });
        const { result: artifactId, readSnapshots, writeTransactions } = await captureSqliteTransactionModes("Account",
            () => writeAccountNotice({ accountId: rotated.accountId, title: "New sign-in", body, logModule: "test" }));
        expect(readSnapshots).toBe(0);
        expect(writeTransactions).toBe(1);
        expect(artifactId).not.toBeNull();
        const stored = await db.artifact.findUniqueOrThrow({ where: { id: artifactId! }, select: { dataEncryptionKey: true } });
        const envelope = new Uint8Array(stored.dataEncryptionKey);
        expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: rotated.retiredContent.secretKey })).toBeNull();
        expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipient: rotated.currentRecipient,
            purpose: "account-notice", kem: await loadXWingDraft11() })).toHaveLength(32);
    });

    it("seals webhook delivery content to the current Account key", async () => {
        const rotated = await createRotatedE2eeAccount({ seed: 43 });
        const content = PluginWebhookDeliveryContentV1Schema.parse({ v: 1, receivedAtMs: 1, contentType: "application/json",
            headers: [], rawBodyBytes: 2, rawBodyBase64: "e30=", verified: { verifier: "capabilityUrl_v1", providerDeliveryId: "d-1" } });
        const recipient = await inReadSnapshot(tx => readAccountSealRecipientInTx(tx, rotated.accountId));
        const stored = await createPluginWebhookStoredEnvelopeV1({ recipient, content });
        if (!stored.ok || stored.envelope.t === "plain") throw new Error("Expected sealed webhook content");
        const sealed = decodeBase64(stored.envelope.c, "base64");
        expect(openBoxBundle({ bundle: sealed, recipientSecretKeyOrSeed: rotated.retiredContent.secretKey })).toBeNull();
        expect(openXWingBoxV1({ envelope: sealed, recipient: rotated.currentRecipient, purpose: "webhook-delivery",
            context: new Uint8Array(0), kem: await loadXWingDraft11() })).not.toBeNull();
    });
});

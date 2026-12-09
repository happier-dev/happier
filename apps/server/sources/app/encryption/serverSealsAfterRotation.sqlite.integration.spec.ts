import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AccountNoticeArtifactBodyV1Schema } from "@happier-dev/protocol/activity/usageNoticeArtifactV1";
import { createAccountScopedCryptoMaterialSnapshotV1 } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { openBoxBundle } from "@happier-dev/protocol/crypto/boxBundle";
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { openXWingBoxV1 } from "@happier-dev/protocol/crypto/xWingBoxV1";
import { loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { PluginWebhookDeliveryContentV1Schema } from "@happier-dev/protocol/plugins/webhooks/deliveryV1";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { prepareWorkflowRunDataKeyV1, resolveWorkflowRunDataKeyV1 } from "@happier-dev/protocol/workflows/workflowRunDataKeyV1";
import tweetnacl from "tweetnacl";

import { writeAccountNotice } from "@/app/activity/writeAccountNotice";
import { createPluginWebhookStoredEnvelopeV1 } from "@/app/plugins/webhooks/storedEnvelope";
import { readAccountSealRecipientInTx } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { readWorkflowRunKeyProjectionInTx, readWorkflowRunRecipientCensusInTx, storeWorkflowRunInitialKeyEnvelopesInTx } from "@/app/workflows/workflowRunAccess";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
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

    it("admits and projects a Workflow Run owner key for the current signed Account recipient", async () => {
        const { accountId, rotatedRoot, retiredContent } = await createRotatedE2eeAccount({ seed: 47 });
        const now = new Date();
        const createRun = (id: string) => db.automationRun.create({ data: {
            id, accountId, originKind: "direct", causeKind: null, state: "queued", scheduledAt: now, dueAt: now,
            workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "opaque-to-key-storage",
        } });
        const runId = crypto.randomUUID();
        const admission = { actorAccountId: accountId, runId, sourceArtifactId: null, visibleTeamId: null, encryptionMode: "e2ee" as const };
        const census = await inReadSnapshot(tx => readWorkflowRunRecipientCensusInTx(tx, admission));
        const { mode, contentKeyFingerprint, version } = census.ownerAccountCurrentness;
        if (mode !== "e2ee" || contentKeyFingerprint === null) throw new Error("Expected the rotated Account witness");
        const encryption = { kind: "available" as const, witness: { mode, contentKeyFingerprint, version },
            material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee", material: {
                type: "legacy", secret: tweetnacl.randomBytes(32), legacyContentKey: retiredContent.secretKey, contentRoot: rotatedRoot,
            } }) };
        const dataKey = tweetnacl.randomBytes(32);
        const retired = {
            recipientAccountId: accountId,
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(retiredContent.publicKey),
            encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: "workflow-run", suite: "legacy",
                dataKey, recipientPublicKey: retiredContent.publicKey, randomBytes: tweetnacl.randomBytes })),
        };
        await createRun(runId);
        await expect(inTx(tx => storeWorkflowRunInitialKeyEnvelopesInTx(tx,
            { ...admission, recipientKeyEnvelopes: [retired] }))).rejects.toMatchObject({ code: "content_unavailable" });

        // A retained classical row remains available to the owner after rotation.
        const historical = await createRun(crypto.randomUUID());
        await db.workflowRunDataKeyEnvelope.create({ data: { ...retired, runId: historical.id, encryptedDataKey: decodeBase64(retired.encryptedDataKey) } });
        const oldCensus = await inReadSnapshot(tx => readWorkflowRunKeyProjectionInTx(tx, { actorAccountId: accountId, runId: historical.id }));
        expect(oldCensus.callerDataEncryptionKey).toBe(retired.encryptedDataKey);
        await expect(resolveWorkflowRunDataKeyV1({ encryption, census: oldCensus })).resolves.toMatchObject({
            kind: "available", encryption: { runCrypto: { mode: "e2ee", runDataKey: dataKey } },
        });

        const { runCrypto, recipientKeyEnvelopes } = await prepareWorkflowRunDataKeyV1({ accountId, encryption, census, randomBytes: tweetnacl.randomBytes });
        await inTx(tx => storeWorkflowRunInitialKeyEnvelopesInTx(tx, { ...admission, recipientKeyEnvelopes }));
        const stored = await inReadSnapshot(tx => readWorkflowRunKeyProjectionInTx(tx, admission));
        expect(stored.callerDataEncryptionKey).toBe(recipientKeyEnvelopes[0].encryptedDataKey);
        await expect(resolveWorkflowRunDataKeyV1({ encryption, census: stored })).resolves.toMatchObject({
            kind: "available", encryption: { runCrypto },
        });
    });
});

import { randomBytes, randomUUID } from "node:crypto";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1, sealOwnResourceDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import type { XWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingBoxV1";
import { loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { refreshOwnResourceKeyCopyV1, requireOwnAccountSealRecipientV1 } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { readStoredSessionDataKeyEnvelopeInTx } from "./sessionDataKeyEnvelopePersistence";
import { applySessionDataKeyEnvelopes } from "./sessionDataKeyEnvelopeService";

const bytes = (length: number) => new Uint8Array(randomBytes(length));

describe("Session owner key copy after a recovery-key replacement (SQLite)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-session-owner-refresh-", initAuth: false,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function retainedSession(suite: "self" | "other" | "legacy") {
        const dataKey = bytes(32);
        const sessionId = randomUUID();
        // The copy a Session was born with, sealed to a content root the owner has since replaced.
        const seed = suite === "self" ? 41 : suite === "other" ? 42 : 43;
        const predecessorRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(seed));
        const kem = await loadXWingDraft11();
        let retained = "";
        let oldRecipient: XWingDraft11Recipient | undefined;
        const owner = await createRotatedE2eeAccount({ seed, beforeRotation: async (accountId, predecessorPublicKey, predecessorRecipient) => {
            oldRecipient = predecessorRecipient;
            const envelope = suite === "other"
                ? sealEncryptedDataKeyEnvelopeV1({ suite, purpose: "session", dataKey,
                    recipientPublicKey: predecessorRecipient.publicKey, kem, randomBytes: bytes })
                : sealOwnResourceDataKeyEnvelopeV1({ purpose: "session", dataKey, randomBytes: bytes,
                    ...(suite === "self" ? { contentRoot: predecessorRoot } : { predecessorPublicKey }) });
            retained = encodeBase64(envelope, "base64");
            await db.session.create({ data: { id: sessionId, accountId, tag: randomUUID(), encryptionMode: "e2ee",
                metadata: JSON.stringify({ t: "encrypted", c: "" }), seq: 1 } });
            await db.sessionDataKeyEnvelope.create({ data: { sessionId, recipientAccountId: accountId,
                encryptedDataKey: Buffer.from(decodeBase64(retained, "base64")) } });
        } });
        if (!oldRecipient) throw new Error("Expected the historical recipient");
        const retainedEnvelope = decodeBase64(retained, "base64");
        const opened = suite === "self"
            ? openEncryptedDataKeyEnvelopeV1({ envelope: retainedEnvelope, purpose: "session", contentRoot: predecessorRoot })
            : suite === "other"
                ? openEncryptedDataKeyEnvelopeV1({ envelope: retainedEnvelope, purpose: "session", recipient: oldRecipient, kem })
                : openEncryptedDataKeyEnvelopeV1({ envelope: retainedEnvelope, recipientSecretKeyOrSeed: owner.retiredContent.secretKey });
        expect(opened).toEqual(dataKey);
        if (!opened) throw new Error("Expected the historical key to open");
        const homeId = await getOrCreateServerIdentityId();
        const current = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.accountId]))).get(owner.accountId);
        if (!current) throw new Error("Expected the owner's current recipient");
        const ownRecipient = await requireOwnAccountSealRecipientV1({ signedXWingRecipient: current.signedXWingRecipient, homeId,
            own: { accountId: owner.accountId, xWingPublicKey: owner.currentRecipient.publicKey } });
        const stored = () => inTx(tx => readStoredSessionDataKeyEnvelopeInTx(tx, { sessionId, recipientAccountId: owner.accountId }));
        const refreshAs = (actorAccountId: string, openedDataEncryptionKey: string) => {
            const authoredByAccount = suite === "self" ? {
                authoredBy: "account" as const,
                sealOwnDataKey: async (key: Uint8Array) => encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
                    purpose: "session", dataKey: key, contentRoot: owner.rotatedRoot, randomBytes: bytes,
                }), "base64"),
            } : {};
            return refreshOwnResourceKeyCopyV1({
                purpose: "session", dataKey: opened, openedDataEncryptionKey, ownRecipient, randomBytes: bytes,
                ...authoredByAccount,
                opensContent: key => Buffer.from(key).equals(dataKey),
                commit: async ({ expectedDataEncryptionKey, recipientKeyEnvelopes }) => {
                    const result = await applySessionDataKeyEnvelopes({ actorAccountId, sessionId,
                        authentication: createPresentUserSessionAccessAuthentication(),
                        entries: recipientKeyEnvelopes, expectedOwnerDataEncryptionKey: expectedDataEncryptionKey });
                    if (!result.ok) throw new Error(result.error);
                    return { appliedRecipientAccountIds: recipientKeyEnvelopes.map(entry => entry.recipientAccountId), skippedRecipientAccountIds: [] };
                },
            });
        };
        return { owner, dataKey, retained, ownRecipient, stored, refreshAs };
    }

    it.each(["self", "other", "legacy"] as const)("preserves an owner Session's %s envelope across recovery-key replacement", async suite => {
        const { owner, dataKey, retained, ownRecipient, stored, refreshAs } = await retainedSession(suite);
        const refreshed = await refreshAs(owner.accountId, retained);
        const row = await stored();
        expect(encodeBase64(new Uint8Array(row!.encryptedDataKey), "base64")).toBe(refreshed);
        expect(row!.recipientContentPublicKeyFingerprint).toBe(ownRecipient.recipient.bindingFingerprint);
        const envelope = new Uint8Array(row!.encryptedDataKey);
        const kem = await loadXWingDraft11();
        expect(openEncryptedDataKeyEnvelopeV1({ envelope, purpose: "session",
            contentRoot: owner.rotatedRoot })).toEqual(suite === "self" ? dataKey : null);
        expect(openEncryptedDataKeyEnvelopeV1({ envelope, purpose: "session", recipient: owner.currentRecipient, kem }))
            .toEqual(suite === "self" ? null : dataKey);
        // A second device that still holds the old copy loses, and the current one stays.
        await expect(refreshAs(owner.accountId, retained)).rejects.toThrow("recipient_changed");
        expect(encodeBase64(new Uint8Array((await stored())!.encryptedDataKey), "base64")).toBe(refreshed);
    });

});

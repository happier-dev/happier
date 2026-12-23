import { randomBytes, randomUUID } from "node:crypto";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { openEncryptedDataKeyEnvelopeV1, sealOwnResourceDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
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

    async function retainedSession() {
        const dataKey = bytes(32);
        const sessionId = randomUUID();
        // The copy a Session was born with, sealed to a content root the owner has since replaced.
        const retained = encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: "session", dataKey, contentRoot: bytes(32), randomBytes: bytes }), "base64");
        const owner = await createRotatedE2eeAccount({ beforeRotation: async accountId => {
            await db.session.create({ data: { id: sessionId, accountId, tag: randomUUID(), encryptionMode: "e2ee",
                metadata: JSON.stringify({ t: "encrypted", c: "" }), seq: 1 } });
            await db.sessionDataKeyEnvelope.create({ data: { sessionId, recipientAccountId: accountId,
                encryptedDataKey: Buffer.from(decodeBase64(retained, "base64")) } });
        } });
        const homeId = await getOrCreateServerIdentityId();
        const current = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.accountId]))).get(owner.accountId);
        if (!current) throw new Error("Expected the owner's current recipient");
        const ownRecipient = await requireOwnAccountSealRecipientV1({ signedXWingRecipient: current.signedXWingRecipient, homeId,
            own: { accountId: owner.accountId, xWingPublicKey: owner.currentRecipient.publicKey } });
        const stored = () => inTx(tx => readStoredSessionDataKeyEnvelopeInTx(tx, { sessionId, recipientAccountId: owner.accountId }));
        const refreshAs = (actorAccountId: string, openedDataEncryptionKey: string, contentKey = dataKey) => refreshOwnResourceKeyCopyV1({
            purpose: "session", dataKey, openedDataEncryptionKey, ownRecipient, randomBytes: bytes,
            opensContent: key => Buffer.from(key).equals(contentKey),
            commit: async ({ expectedDataEncryptionKey, recipientKeyEnvelopes }) => {
                const result = await applySessionDataKeyEnvelopes({ actorAccountId, sessionId,
                    authentication: createPresentUserSessionAccessAuthentication(),
                    entries: recipientKeyEnvelopes, expectedOwnerDataEncryptionKey: expectedDataEncryptionKey });
                if (!result.ok) throw new Error(result.error);
                return { appliedRecipientAccountIds: recipientKeyEnvelopes.map(entry => entry.recipientAccountId), skippedRecipientAccountIds: [] };
            },
        });
        return { owner, sessionId, dataKey, retained, ownRecipient, stored, refreshAs };
    }

    it("reseals the same Session key to the owner's current key and records its fingerprint", async () => {
        const { owner, dataKey, retained, ownRecipient, stored, refreshAs } = await retainedSession();
        const refreshed = await refreshAs(owner.accountId, retained);
        const row = await stored();
        expect(encodeBase64(new Uint8Array(row!.encryptedDataKey), "base64")).toBe(refreshed);
        expect(row!.recipientContentPublicKeyFingerprint).toBe(ownRecipient.recipient.bindingFingerprint);
        expect(openEncryptedDataKeyEnvelopeV1({ envelope: new Uint8Array(row!.encryptedDataKey), purpose: "session",
            recipient: owner.currentRecipient, kem: await loadXWingDraft11() })).toEqual(dataKey);
        // A second device that still holds the old copy loses, and the current one stays.
        await expect(refreshAs(owner.accountId, retained)).rejects.toThrow("recipient_changed");
        expect(encodeBase64(new Uint8Array((await stored())!.encryptedDataKey), "base64")).toBe(refreshed);
    });

});

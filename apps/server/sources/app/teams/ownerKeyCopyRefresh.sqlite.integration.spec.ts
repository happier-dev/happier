import { randomBytes, randomUUID } from "node:crypto";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag, sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1";
import { ResourceRecipientKeyEnvelopeCommitResponseV1Schema } from "@happier-dev/protocol/teams/resourceGrantAccessV1";
import { refreshOwnResourceKeyCopyV1, requireOwnAccountSealRecipientV1, sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { DISCUSSION_HTTP_PATHS_V1 } from "@happier-dev/protocol/discussions/api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { artifactsRoutes } from "@/app/api/routes/artifacts/artifactsRoutes";
import { registerDiscussionRoutes } from "@/app/api/routes/discussions/registerDiscussionRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";

const bytes = (length: number) => new Uint8Array(randomBytes(length));

describe("The owner's own key copy after a recovery-key replacement (SQLite)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-owner-key-copy-", initAuth: false, initEncrypt: true,
            env: { HAPPIER_FEATURE_SESSIONS__ENABLED: "1", HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    /** An item sealed to the key its owner has since replaced, with another person who may manage its sharing. */
    async function retained(kind: "artifact" | "discussion") {
        const id = randomUUID();
        const dataKey = bytes(32), provenanceKey = bytes(32);
        const updatedAt = new Date("2026-01-02T03:04:05.000Z");
        const kem = await loadXWingDraft11();
        const copies = { data: "", provenance: "" };
        const owner = await createRotatedE2eeAccount({ beforeRotation: async (accountId, _content, predecessor) => {
            const seal = (key: Uint8Array, purpose: "artifact" | "artifact-provenance" | "discussion") => sealEncryptedDataKeyEnvelopeV1({
                suite: "other", purpose, dataKey: key, recipientPublicKey: predecessor.publicKey, kem, randomBytes: bytes });
            const data = seal(dataKey, kind), provenance = seal(provenanceKey, "artifact-provenance");
            copies.data = encodeBase64(data); copies.provenance = encodeBase64(provenance);
            if (kind === "artifact") {
                await db.artifact.create({ data: { id, accountId, header: Buffer.from("header"), headerVersion: 1, body: Buffer.from("body"), bodyVersion: 1,
                    seq: 1, dataEncryptionKey: Buffer.from(data), provenanceDataEncryptionKey: Buffer.from(provenance), updatedAt } });
            } else {
                await db.discussion.create({ data: { id, ownerAccountId: accountId, encryptionMode: "e2ee", dataEncryptionKey: Buffer.from(data),
                    creationLocalId: randomUUID(), creationEqualityEvidenceV1: {}, titleContent: { t: "encrypted", c: "" }, lastMessageAt: updatedAt, updatedAt } });
            }
        } });
        const manager = await createRotatedE2eeAccount();
        const grant = { principalKind: "account", accountId: manager.accountId, accessLevel: "admin", createdByAccountId: owner.accountId } as const;
        const homeId = await getOrCreateServerIdentityId();
        const recipientOf = async (account: typeof owner) => {
            const current = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [account.accountId]))).get(account.accountId);
            return requireOwnAccountSealRecipientV1({ signedXWingRecipient: current?.signedXWingRecipient, homeId,
                own: { accountId: account.accountId, xWingPublicKey: account.currentRecipient.publicKey } });
        };
        const ownRecipient = await recipientOf(owner);
        const managerCopy = await sealAccountRecipientDataKey({ recipient: await recipientOf(manager), purpose: kind, dataKey, randomBytes: bytes });
        const envelope = { recipientAccountId: manager.accountId, recipientContentPublicKeyFingerprint: managerCopy.recipientContentPublicKeyFingerprint,
            encryptedDataKey: Buffer.from(decodeBase64(managerCopy.encryptedDataKey)) };
        if (kind === "artifact") {
            await db.artifactGrant.create({ data: { ...grant, artifactId: id } });
            await db.artifactKeyEnvelope.create({ data: { ...envelope, artifactId: id } });
        } else {
            await db.discussionGrant.create({ data: { ...grant, discussionId: id } });
            await db.discussionKeyEnvelope.create({ data: { ...envelope, discussionId: id } });
        }
        const stored = () => kind === "artifact"
            ? db.artifact.findUniqueOrThrow({ where: { id }, select: { dataEncryptionKey: true, provenanceDataEncryptionKey: true, updatedAt: true } })
            : db.discussion.findUniqueOrThrow({ where: { id }, select: { dataEncryptionKey: true, updatedAt: true } });
        const provenanceCopy = (await sealAccountRecipientDataKey({ recipient: ownRecipient, purpose: "artifact-provenance", dataKey: provenanceKey,
            randomBytes: bytes })).encryptedDataKey;
        const refresh = async (actorAccountId = owner.accountId) => {
            let refreshed: string | undefined;
            await withAuthenticatedTestApp(app => { artifactsRoutes(app); registerDiscussionRoutes(app); }, async app => { refreshed = await refreshOwnResourceKeyCopyV1({
                purpose: kind, dataKey, openedDataEncryptionKey: copies.data, ownRecipient, randomBytes: bytes, opensContent: () => true,
                commit: async input => {
                    const response = await app.inject({ headers: { "x-test-user-id": actorAccountId }, ...(kind === "artifact"
                        ? { method: "POST", url: `/v1/artifacts/${id}/access/key-envelopes`, payload: { ...input, artifactId: id,
                            expectedProvenanceDataEncryptionKey: copies.provenance,
                            recipientKeyEnvelopes: input.recipientKeyEnvelopes.map(row => ({ ...row,
                                encryptedProvenanceDataKey: provenanceCopy })) } }
                        : { method: "PUT", url: DISCUSSION_HTTP_PATHS_V1.recipientEnvelopes.replace(":discussionId", id), payload: input }) });
                    const body = response.json();
                    if (response.statusCode !== 200) throw Object.assign(new Error(body.error), { code: body.error });
                    return ResourceRecipientKeyEnvelopeCommitResponseV1Schema.parse(body);
                },
            }); });
            return refreshed;
        };
        const open = (copy: Uint8Array, purpose: "artifact" | "artifact-provenance" | "discussion") => openEncryptedDataKeyEnvelopeV1({
            envelope: new Uint8Array(copy), purpose, recipient: owner.currentRecipient, kem });
        return { managerAccountId: manager.accountId, dataKey, provenanceKey, stored, refresh, open, updatedAt };
    }

    it.each(["artifact", "discussion"] as const)("stores the owner's resealed copy of an older %s's same key, once, without marking the item as changed", async kind => {
        const f = await retained(kind);
        const before = await f.stored();
        await expect(f.refresh(f.managerAccountId)).rejects.toMatchObject({ code: "recipient_key_unavailable" });
        const afterManagerRequest = await f.stored();
        expect(Buffer.from(afterManagerRequest.dataEncryptionKey).equals(before.dataEncryptionKey)).toBe(true);
        if ("provenanceDataEncryptionKey" in before && "provenanceDataEncryptionKey" in afterManagerRequest) {
            const oldCopy = before.provenanceDataEncryptionKey;
            const newCopy = afterManagerRequest.provenanceDataEncryptionKey;
            expect(oldCopy !== null && newCopy !== null && Buffer.from(newCopy).equals(oldCopy)).toBe(true);
        }

        const refreshed = await f.refresh();
        const row = await f.stored();
        expect(encodeBase64(new Uint8Array(row.dataEncryptionKey)) === refreshed).toBe(true);
        expect(readEncryptedDataKeyEnvelopeV1Tag(row.dataEncryptionKey)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
        const opened = f.open(row.dataEncryptionKey, kind);
        expect(opened !== null && Buffer.from(opened).equals(f.dataKey)).toBe(true);
        if ("provenanceDataEncryptionKey" in row) {
            const provenance = f.open(row.provenanceDataEncryptionKey!, "artifact-provenance");
            expect(provenance !== null && Buffer.from(provenance).equals(f.provenanceKey)).toBe(true);
        }
        expect(row.updatedAt).toEqual(f.updatedAt);
        // A second device that still holds the old copy loses, and the current one stays.
        await expect(f.refresh()).rejects.toMatchObject({ code: `${kind}_data_key_changed` });
        expect(Buffer.from((await f.stored()).dataEncryptionKey).equals(row.dataEncryptionKey)).toBe(true);
    });

});

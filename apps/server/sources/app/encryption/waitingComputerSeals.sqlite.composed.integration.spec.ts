import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import tweetnacl from "tweetnacl";

import { AccountNoticeArtifactBodyV1Schema, readAccountNoticeArtifactV1 } from "@happier-dev/protocol/activity/usageNoticeArtifactV1";
import { openArtifactSealedHeaderV1 } from "@happier-dev/protocol/artifacts/artifactSealedForV1";
import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Tag } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1";
import { sealPublicShareReviewEmailV1 } from "@happier-dev/protocol/sharing/storedContentPublicShareV1";

import { writeAccountNotice } from "@/app/activity/writeAccountNotice";
import { readArtifactAccountEncryptionMigrationInventoryInTx } from "@/app/artifacts/artifactAccountEncryptionMigrationInventory";
import { projectPublicArtifactReview } from "@/app/share/publicArtifactReview";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createSignedAccountContentBinding, createWaitingComputerFixture, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { ArtifactEncryption } from "../../../../ui/sources/sync/encryption/artifactEncryption";
import { Encryption } from "../../../../ui/sources/sync/encryption/encryption";

describe("What the Home seals for a person while one of their computers waits for the new key", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-waiting-computer-seals-", initAuth: true, initEncrypt: true, env: {
            HAPPIER_SERVER_IDENTITY_ID: "srv_waiting_computer_seals",
        } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function fixture() {
        const secret = tweetnacl.randomBytes(32);
        const encryption = await Encryption.create(secret);
        const { id: accountId } = await db.account.create({ data: { encryptionMode: "e2ee",
            ...createSignedAccountContentBinding(encryption.contentDataKey, tweetnacl.sign.keyPair.fromSeed(secret)) } });
        await createWaitingComputerFixture(accountId);
        const { binding } = await enrollE2eeFixtureAccount(accountId, secret);
        expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { accountScopedWriteV2At: true } }))
            .toEqual({ accountScopedWriteV2At: null });
        return { accountId, encryption, binding };
    }

    it("seals an Inbox notice to the new key, and the App opens it", async () => {
        const { accountId, encryption } = await fixture();
        const body = AccountNoticeArtifactBodyV1Schema.parse({ v: 1, source: { kind: "host", topic: "account_sign_in" },
            type: "update", resolved: false, signInId: "sign-in-while-waiting" });
        const artifactId = await writeAccountNotice({ accountId, title: "New sign-in", body, logModule: "test" });
        const inventory = await inReadSnapshot(tx => readArtifactAccountEncryptionMigrationInventoryInTx({ tx, accountId, limit: 10 }));
        const notice = inventory?.items.find(item => item.id === artifactId);
        if (!notice) throw new Error("Missing the Home notice");
        expect(readEncryptedDataKeyEnvelopeV1Tag(Buffer.from(notice.dataEncryptionKey, "base64"))).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);

        const key = await encryption.decryptEncryptionKey(notice.dataEncryptionKey, { accountId, serverId: "fixture-home",
            dataKeyPurpose: notice.dataKeyPurpose ?? "artifact", workClass: "interactive" });
        if (!key) throw new Error("Expected the App to open the notice key");
        const content = new ArtifactEncryption(key);
        const header = openArtifactSealedHeaderV1(await content.decryptHeaderRaw(notice.header), notice.id)?.header;
        const opened = await content.decryptBody(notice.body);
        expect(readAccountNoticeArtifactV1({ header, body: opened?.body })).toMatchObject({ title: "New sign-in", signInId: "sign-in-while-waiting" });
    });

    it("asks a reviewer to seal their email address to the new key, and the App opens it", async () => {
        const { accountId, encryption, binding } = await fixture();
        const share = { createdByUserId: accountId, commentMode: "open", commentVisibility: "everyone",
            reviewDiscussionId: randomUUID(), sealedDiscussionKey: new Uint8Array(32), cloudDesignSourceHasContentKey: null };
        const review = await inReadSnapshot(tx => projectPublicArtifactReview(tx,
            share as unknown as Parameters<typeof projectPublicArtifactReview>[1], "e2ee", true));
        if (!review || review.email.mode === "hidden" || review.email.mode === "plain") throw new Error("Expected an encrypted address");
        expect(review.email).toEqual({ mode: "encrypted-other", publicKey: Buffer.from(binding.xWingDraft11Pk, "base64url").toString("base64") });

        const email = await sealPublicShareReviewEmailV1("reviewer@example.test", review.email, tweetnacl.randomBytes);
        await expect(encryption.openPublicShareReviewEmails([email])).resolves.toEqual(["reviewer@example.test"]);
    });
});

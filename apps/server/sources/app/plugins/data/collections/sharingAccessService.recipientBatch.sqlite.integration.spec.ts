import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";

import { readCollectionRecipientCensusInTx, readCollectionResourceRecipientCensusesBatchInTx } from "./sharingAccessService";

describe("Plugin collection recipient census", () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: "happier-sharingAccessService-", initAuth: false, env: {
            HAPPIER_SERVER_IDENTITY_ID: "srv_collection_recipient_batch",
            HAPPIER_PUBLIC_SERVER_URL: "https://collection-recipient-batch.example.test",
        } });
    }, 180_000);

    afterAll(async () => {
        await sqlite?.close();
    });

    it("returns a large Team audience in Account ID order", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const memberIds = Array.from({ length: 1_050 }, (_, i) => `batch-coll-m-${String(i).padStart(4, "0")}-${randomUUID().slice(0, 6)}`);
        await db.account.createMany({ data: memberIds.map((id) => ({ id, encryptionMode: "plain" })) });
        const rotated = await createRotatedE2eeAccount({ existingAccountId: memberIds[0] });
        const team = await db.team.create({ data: { name: "Large Collection Team" } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: "owner" },
                ...memberIds.map((accountId) => ({ teamId: team.id, accountId, role: "member" as const })),
            ],
        });
        const contract = await db.pluginCollectionContract.create({
            data: {
                pluginId: "com.example.batch.coll",
                collectionId: "items",
                schemaVersion: 1,
                contractDigest: "A".repeat(43),
                normalizedSchema: { type: "object", properties: {} },
                indexes: [],
                relations: [],
                privacyProjection: {},
            },
        });
        const row = await db.pluginCollectionRow.create({
            data: {
                accountId: owner.id,
                pluginId: contract.pluginId,
                collectionId: contract.collectionId,
                rowId: "row-1",
                schemaVersion: 1,
                revision: 1,
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                contentEnvelope: { t: "plain", v: { hello: "world" } },
            },
        });
        await db.pluginCollectionGrant.create({
            data: {
                rowDbId: row.id,
                principalKind: "team",
                teamId: team.id,
                accessLevel: "view",
                createdByAccountId: owner.id,
            },
        });

        const census = await inReadSnapshot(tx => readCollectionRecipientCensusInTx(tx, {
            actorAccountId: owner.id,
            ownerAccountId: owner.id,
            pluginId: contract.pluginId,
            collectionId: contract.collectionId,
            rowId: row.rowId,
        }));

        const privateRow = await db.pluginCollectionRow.create({
            data: {
                accountId: owner.id,
                pluginId: contract.pluginId,
                collectionId: contract.collectionId,
                rowId: "private-row",
                schemaVersion: 1,
                revision: 1,
                contractId: contract.id,
                contractDigest: contract.contractDigest,
                contentEnvelope: { t: "plain", v: { hello: "private" } },
            },
        });
        const batch = await inReadSnapshot(tx => readCollectionResourceRecipientCensusesBatchInTx(tx, {
            ownerAccountId: owner.id,
            rowDbIds: [row.id, privateRow.id, row.id],
        }));

        expect(census.recipients.map(recipient => recipient.recipientAccountId)).toEqual([owner.id, ...memberIds].sort());
        expect(batch.size).toBe(2);
        expect(batch.get(row.id)?.recipients).toEqual(census.recipients);
        expect(batch.get(row.id)?.recipients.find(recipient => recipient.recipientAccountId === rotated.accountId))
            .toMatchObject({ signedXWingRecipient: { binding: { v: 2, accountId: rotated.accountId } }, encryptedDataKey: null });
        expect(batch.get(privateRow.id)?.recipients.map(recipient => recipient.recipientAccountId)).toEqual([owner.id]);
    });
});

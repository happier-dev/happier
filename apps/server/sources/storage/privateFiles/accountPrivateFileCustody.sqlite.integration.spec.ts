import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { settleAccountPrivateFileUploadsInTx } from "./accountPrivateFileCustody";

describe("Private file writing custody on SQLite", () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: "happier-private-file-custody-", initAuth: false });
    }, 180_000);

    afterAll(async () => {
        await sqlite?.close();
    });

    it("settles a large batch of exact writing locators for one account", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const files = Array.from({ length: 1_000 }, (_, index) => ({
            path: `attachment/${index}`,
            writingReuseKey: `discussion-attachment-writing-v1:${index}`,
        }));
        const otherFile = { accountId: other.id, path: files[0]!.path, reuseKey: files[0]!.writingReuseKey };
        const unrelated = { accountId: owner.id, path: "unrelated", reuseKey: files[0]!.writingReuseKey };
        await db.uploadedFile.createMany({ data: [
            ...files.map(({ path, writingReuseKey }) => ({ accountId: owner.id, path, reuseKey: writingReuseKey })),
            otherFile,
            unrelated,
        ] });

        await expect(inTx(tx => settleAccountPrivateFileUploadsInTx(tx, { accountId: owner.id, files }))).resolves.toBe("settled");

        expect(await db.uploadedFile.findMany({
            where: { accountId: { in: [owner.id, other.id] } },
            select: { accountId: true, path: true, reuseKey: true },
        })).toEqual(expect.arrayContaining([otherFile, unrelated]));
        expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(1);
    });
});

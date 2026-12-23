import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";

import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db, initDbMysql, initDbPostgres } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { writeSessionDataKeyEnvelopeInTx } from "./sessionDataKeyEnvelopePersistence";
import { readSessionDataKeyEnvelopeDuePage } from "./sessionDataKeyEnvelopeService";

describe("Session envelope due storage", () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        const provider = process.env.HAPPIER_DB_PROVIDER;
        if (provider === "postgres" || provider === "mysql") {
            const testUrl = process.env[provider === "postgres" ? "HAPPIER_TEST_POSTGRES_DATABASE_URL" : "HAPPIER_TEST_MYSQL_DATABASE_URL"];
            if (!testUrl || testUrl !== process.env.DATABASE_URL) throw new Error("Disposable database required");
            if (provider === "postgres") initDbPostgres();
            else await initDbMysql();
            await db.$connect();
        } else sqlite = await createLightSqliteHarness({ tempDirPrefix: "happier-session-envelope-due-" });
    }, 120_000);
    afterAll(async () => { if (sqlite) await sqlite.close(); else await db.$disconnect(); });

    async function createOwnedSession(owner: Awaited<ReturnType<typeof createRotatedE2eeAccount>>) {
        const session = await db.session.create({ data: { accountId: owner.accountId, tag: randomUUID(), metadata: "{}",
            metadataLayoutVersion: 1, encryptionMode: "e2ee", currentStorageState: "hosted" } });
        expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, {
            sessionId: session.id, recipientAccountId: owner.accountId, suite: "self", markRecipientChanged: false,
            encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ suite: "self", purpose: "session",
                contentRoot: owner.rotatedRoot, dataKey: randomBytes(32), randomBytes }),
        }))).toEqual({ ok: true });
        return session;
    }

    it("lists a waiting direct recipient for its sharer until access is removed", async () => {
        const owner = await createRotatedE2eeAccount();
        const recipient = await createRotatedE2eeAccount();
        await db.userRelationship.create({ data: { fromUserId: owner.accountId, toUserId: recipient.accountId, status: "friend" } });
        const session = await createOwnedSession(owner);
        const grant = await db.sessionGrant.create({ data: { principalKind: "account", sessionId: session.id,
            accountId: recipient.accountId, createdByAccountId: owner.accountId, accessLevel: "view" } });
        const readDue = (actorAccountId: string) => readSessionDataKeyEnvelopeDuePage({
            actorAccountId, query: { limit: 10 }, authentication: createPresentUserSessionAccessAuthentication(),
        });
        expect(await readDue(owner.accountId)).toEqual({ nextCursor: null, embeds: [], items: [{ sessionId: session.id,
            recipient: expect.objectContaining({ kind: "account", directGrantId: grant.id, accountId: recipient.accountId }) }] });
        expect(await readDue(recipient.accountId)).toEqual({ items: [], embeds: [], nextCursor: null });
        await db.sessionGrant.delete({ where: { id: grant.id } });
        expect(await readDue(owner.accountId)).toEqual({ items: [], embeds: [], nextCursor: null });
    });

    it("stores an Embed envelope with or without a key and removes it with its parent key or Session", async () => {
        const owner = await createRotatedE2eeAccount();
        const token = () => db.accountApiToken.create({ data: { id: randomUUID(), accountId: owner.accountId,
            displayPrefix: "hap_v1_fixture", secretDigest: randomUUID(), label: "{}" } });
        const [firstToken, secondToken] = [await token(), await token()];
        const session = await createOwnedSession(owner);
        const read = () => db.sessionEmbedDataKeyEnvelope.findMany({ where: { sessionId: session.id },
            orderBy: { embedTokenId: "asc" }, select: { embedTokenId: true, encryptedDataKey: true } });
        await db.sessionEmbedDataKeyEnvelope.createMany({ data: [firstToken, secondToken].map(({ id }) => ({
            sessionId: session.id, embedTokenId: id, encryptedDataKey: null })) });
        expect((await read()).map(row => row.encryptedDataKey)).toEqual([null, null]);
        // Longer than MySQL's plain BLOB prefix, so a truncated column type would show here.
        const bytes = new Uint8Array(randomBytes(70_000));
        await db.sessionEmbedDataKeyEnvelope.update({ where: { sessionId_embedTokenId: { sessionId: session.id, embedTokenId: firstToken.id } },
            data: { encryptedDataKey: bytes } });
        await db.accountApiToken.delete({ where: { id: secondToken.id } });
        const [remaining, ...rest] = await read();
        expect(rest).toEqual([]);
        expect(remaining?.embedTokenId).toBe(firstToken.id);
        expect(Buffer.from(remaining!.encryptedDataKey!).equals(Buffer.from(bytes))).toBe(true);
        await db.session.delete({ where: { id: session.id } });
        expect(await db.sessionEmbedDataKeyEnvelope.count({ where: { embedTokenId: firstToken.id } })).toBe(0);
    });
});

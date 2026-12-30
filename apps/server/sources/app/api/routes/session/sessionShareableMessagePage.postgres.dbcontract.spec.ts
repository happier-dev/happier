import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_SERIALIZED_BYTES_V1 } from "@happier-dev/protocol/sessions/messages/sessionExternalShareableTranscriptV1";
import { SessionExternalShareableMessagesPageV1Schema } from "@happier-dev/protocol/sessions/messages/sessionMessagesPageV1";

import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from "@/storage/db";

import { registerSessionMessageRoutes } from "./registerSessionMessageRoutes";

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("PostgreSQL shareable message page", () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Run with the disposable PostgreSQL DB-contract harness");
        }
        initDbPostgres();
        await db.$connect();
    });

    afterAll(async () => {
        await shutdownDbClient();
    });

    it("pages turns past a begun turn that has no transcript range yet", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        try {
            const session = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain", seq: 2 },
            });
            await db.sessionMessage.createMany({ data: [1, 2].map(seq => ({ sessionId: session.id, seq, localId: `local-${seq}`,
                messageRole: "user", content: { t: "plain", v: { role: "user", content: { type: "text", text: `prompt ${seq}` } } } })) });
            await db.sessionTurn.createMany({ data: [1, 2, null].map(seq => ({
                sessionId: session.id, turnId: `turn-${seq}`, status: seq === null ? "in_progress" : "completed", startedAt: BigInt(seq ?? 3),
                updatedAt: BigInt(seq ?? 3), transcriptAnchorProjectionVersion: 1, transcriptAnchorMinSeq: seq, transcriptAnchorMaxSeq: seq,
                transcriptAnchorsJson: seq === null ? null : JSON.stringify({ startUserMessageSeq: seq, userMessageSeqs: [seq] }),
            })) });
            await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
                const read = async (cursor = "") => (await app.inject({
                    method: "GET", url: `/v1/sessions/${session.id}/messages?projection=turns&limit=1${cursor}`,
                    headers: { "x-test-user-id": owner.id },
                })).json();
                expect(await read()).toMatchObject({ messages: [{ seq: 2 }], hasMore: true, nextBeforeSeq: 2 });
                expect(await read("&beforeSeq=2")).toMatchObject({ messages: [{ seq: 1 }], hasMore: false, nextBeforeSeq: null });
            });
        } finally {
            await db.sessionMessage.deleteMany({ where: { session: { accountId: owner.id } } });
            await db.session.deleteMany({ where: { accountId: owner.id } });
            await db.account.delete({ where: { id: owner.id } });
        }
    });

    it("carries a clipped prompt as a witness and resumes at each raw cursor", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        try {
            const session = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain", seq: 3 },
            });
            await db.sessionMessage.createMany({
                data: [
                    { seq: 1, role: "user", text: "prompt" },
                    { seq: 2, role: "agent", text: "x".repeat(1_400_000) },
                    { seq: 3, role: "agent", text: "y".repeat(800_000) },
                ].map(({ seq, role, text }) => ({
                    sessionId: session.id, seq, localId: `local-${seq}`, messageRole: role,
                    content: { t: "plain", v: { role, content: { type: "text", text } } },
                })),
            });
            await db.sessionTurn.create({
                data: {
                    sessionId: session.id, turnId: "turn", status: "completed", startedAt: 1n, updatedAt: 3n,
                    terminalAt: 3n, transcriptAnchorProjectionVersion: 1, transcriptAnchorMinSeq: 1, transcriptAnchorMaxSeq: 3,
                    transcriptAnchorsJson: JSON.stringify({
                        startUserMessageSeq: 1, userMessageSeqs: [1], startSeqInclusive: 1,
                        endSeqInclusive: 3, finalAssistantMessageSeq: 3,
                    }),
                },
            });
            await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
                const url = `/v1/sessions/${session.id}/messages?scope=main&projection=externalShareableV1`;
                const read = async (cursor = "") => {
                    const response = await app.inject({
                        method: "GET", url: url + cursor,
                        headers: {
                            "x-test-user-id": owner.id,
                            "x-happier-account-stored-content-protocol": String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
                        },
                    });
                    expect(response.statusCode).toBe(200);
                    expect(Buffer.byteLength(response.body)).toBeLessThanOrEqual(EXTERNAL_SHAREABLE_TRANSCRIPT_MAX_SERIALIZED_BYTES_V1);
                    return SessionExternalShareableMessagesPageV1Schema.parse(response.json());
                };
                const backward = await read();
                expect(backward).toMatchObject({
                    messages: [{ seq: 3 }], hasMore: true, nextBeforeSeq: 3, nextAfterSeq: null,
                    externalShareableSnapshot: { turns: [{ turnId: "turn" }], referencedUserRows: [{ seq: 1, localId: "local-1" }] },
                });
                expect(await read(`&beforeSeq=${backward.nextBeforeSeq}`)).toMatchObject({
                    messages: [{ seq: 2 }, { seq: 1 }], hasMore: false, nextBeforeSeq: null,
                });
                const forward = await read("&afterSeq=0");
                expect(forward).toMatchObject({ messages: [{ seq: 1 }, { seq: 2 }], nextAfterSeq: 2, hasMore: true });
                expect(await read(`&afterSeq=${forward.nextAfterSeq}`)).toMatchObject({
                    messages: [{ seq: 3 }], hasMore: false, nextAfterSeq: null,
                    externalShareableSnapshot: { referencedUserRows: [{ seq: 1, localId: "local-1" }] },
                });
            });
        } finally {
            await db.sessionMessage.deleteMany({ where: { session: { accountId: owner.id } } });
            await db.session.deleteMany({ where: { accountId: owner.id } });
            await db.account.delete({ where: { id: owner.id } });
        }
    });
});

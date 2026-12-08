import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    createPlainSessionOwnerMetadataEnvelopeV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from "@happier-dev/protocol";
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { observePostgresSessionRows } from "@/app/api/routes/session/sessionDetailSql.postgres.testkit";
import { registerPublicShareReadRoutes } from "./registerPublicShareReadRoutes";

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("Public share Account read cost", () => {
    let wire: Awaited<ReturnType<typeof observePostgresSessionRows>>;

    beforeAll(async () => {
        const url = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!url || url !== process.env.DATABASE_URL) throw new Error("Run with the disposable PostgreSQL DB-contract harness");
        wire = await observePostgresSessionRows(url);
        vi.stubEnv("DATABASE_URL", wire.databaseUrl);
        initDbPostgres();
        await db.$connect();
    });

    afterAll(async () => {
        await shutdownDbClient();
        await wire?.close();
        vi.unstubAllEnvs();
    });

    it("reads owner currentness with the metadata profile and fetches the message-page profile only for consent", async () => {
        const owner = await db.account.create({ data: { name: "Synthetic Owner", encryptionMode: "plain" } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: "plain",
            metadata: '{"v":1}', metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} })) } });
        const token = randomUUID();
        await db.publicSessionShare.create({ data: { sessionId: session.id, createdByUserId: owner.id,
            tokenHash: createHash("sha256").update(token).digest(), isConsentRequired: true } });
        const headers = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
        const url = `/v1/public-share/${token}`;
        await withAuthenticatedTestApp(registerPublicShareReadRoutes, async app => {
            const read = async (target: string) => {
                const start = wire.statements.length;
                const response = await app.inject({ method: "GET", url: target, headers });
                const accountReads = wire.statements.slice(start).filter(({ query }) =>
                    /\bFROM\s+(?:"public"\.)?"Account"/.test(query)).length;
                return { response, accountReads };
            };
            const metadata = await read(`${url}?consent=true`);
            expect(metadata.response.statusCode, metadata.response.body).toBe(200);
            expect(metadata.response.json()).toMatchObject({ owner: { id: owner.id }, session: { id: session.id } });
            const refused = await read(`${url}/messages`);
            expect(refused.response.statusCode).toBe(403);
            expect(refused.response.json()).toMatchObject({ requiresConsent: true, owner: { id: owner.id } });
            const page = await read(`${url}/messages?consent=true`);
            expect(page.response.statusCode, page.response.body).toBe(200);
            expect(page.response.json()).toMatchObject({ messages: [], hasMore: false });
            expect([metadata.accountReads, refused.accountReads, page.accountReads]).toEqual([1, 1, 0]);
        });
    });
});

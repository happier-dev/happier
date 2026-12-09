import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/storage/db";
import * as inTxModule from "@/storage/inTx";
import * as sessionAccessModule from "@/app/session/access/sessionAccess";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { publicShareRoutes } from "./publicShareRoutes";
import { PUBLIC_SHARE_MESSAGES_ACCESS_TOKEN_HEADER } from "./publicShareMessageAccessGrant";

describe("Public share write & pagination SQL/TX cost contracts (W26-L, real SQLite)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w26l-public-share-cost-",
            initEncrypt: true,
            initFiles: true,
            env: {
                HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
                HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: "preview.example.org",
                HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: "1",
            },
        });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it("resolves session access once on POST /v1/sessions/:sessionId/public-share and uses inReadSnapshot for beforeSeq pagination", async () => {
        const owner = await db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" },
        });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: crypto.randomUUID(),
                metadata: JSON.stringify({ v: 1 }),
                ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
                metadataLayoutVersion: 1,
                encryptionMode: "plain",
                currentStorageState: "hosted",
                seq: 3,
                messages: {
                    create: [
                        { seq: 1, content: { t: "plain", v: { role: "user", content: { type: "text", text: "msg-1" } } } },
                        { seq: 2, content: { t: "plain", v: { role: "user", content: { type: "text", text: "msg-2" } } } },
                        { seq: 3, content: { t: "plain", v: { role: "user", content: { type: "text", text: "msg-3" } } } },
                    ],
                },
            },
        });

        await withAuthenticatedTestApp(app => { publicShareRoutes(app); }, async app => {
            const accessSpy = vi.spyOn(sessionAccessModule, "resolveSessionAccessForOperation");
            const lookupId = crypto.randomUUID();
            try {
                const created = await app.inject({
                    method: "POST",
                    url: `/v1/sessions/${session.id}/public-share`,
                    headers: { "x-test-user-id": owner.id },
                    payload: { lookupId, keyDerivation: "fragment_v1" },
                });
                expect(created.statusCode, created.body).toBe(200);
                // Must authorize once inside writeSessionPublicShare, never twice across route + service.
                expect(accessSpy).toHaveBeenCalledTimes(1);

                const viewerOrigin = created.json().viewerOrigin as string;
                const host = new URL(viewerOrigin).host;

                // Initial open (no beforeSeq) consumes a use inside write inTx and returns messagesAccessToken.
                const inTxSpy = vi.spyOn(inTxModule, "inTx");
                const inReadSpy = vi.spyOn(inTxModule, "inReadSnapshot");
                try {
                    const firstPage = await app.inject({
                        method: "GET",
                        url: `/v1/public-shares/${lookupId}/content?limit=2`,
                        headers: { host },
                    });
                    expect(firstPage.statusCode, firstPage.body).toBe(200);
                    const firstBody = firstPage.json();
                    expect(firstBody.content.messages).toHaveLength(2);
                    expect(firstBody.content.hasMore).toBe(true);
                    expect(firstBody.messagesAccessToken).toBeTruthy();
                    expect(inTxSpy).toHaveBeenCalledTimes(1);

                    // Paginating older messages with beforeSeq is a pure read: must use inReadSnapshot (0 write inTx calls!).
                    inTxSpy.mockClear();
                    inReadSpy.mockClear();
                    const secondPage = await app.inject({
                        method: "GET",
                        url: `/v1/public-shares/${lookupId}/content?limit=2&beforeSeq=${firstBody.content.nextBeforeSeq}`,
                        headers: {
                            host,
                            [PUBLIC_SHARE_MESSAGES_ACCESS_TOKEN_HEADER]: firstBody.messagesAccessToken,
                        },
                    });
                    expect(secondPage.statusCode, secondPage.body).toBe(200);
                    const secondBody = secondPage.json();
                    expect(secondBody.content.messages).toHaveLength(1);
                    expect(secondBody.content.hasMore).toBe(false);
                    expect(inTxSpy).toHaveBeenCalledTimes(0);
                    expect(inReadSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
                } finally {
                    inTxSpy.mockRestore();
                    inReadSpy.mockRestore();
                }
            } finally {
                accessSpy.mockRestore();
            }
        });
    });
});

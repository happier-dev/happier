import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { registerSessionArchiveRoutes } from "@/app/api/routes/session/registerSessionArchiveRoutes";

function touchesSessionTable(sql: string): boolean {
    return /\b(?:FROM|UPDATE)\s+(?:["`]?main["`]?\.)?["`]?Session["`]?\b/iu.test(sql);
}

function selectsSessionContentBlobs(sql: string): boolean {
    return /["`](?:metadataBytes|agentStateBytes|metadata|agentState)["`]/u.test(sql);
}

function isStandaloneSessionAccountIdSelect(sql: string): boolean {
    return /^SELECT\s+(?:["`]?main["`]?\.)?["`]?Session["`]?\.["`]?accountId["`]?\s+FROM\s+(?:["`]?main["`]?\.)?["`]?Session["`]?\b/iu.test(sql.trim());
}

describe("session archive & unarchive SQL projection cost (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    const observedStatements: string[] = [];

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "archive-projection-cost-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            onSqliteStatementAttempt: (sql) => {
                observedStatements.push(sql);
            },
        });
    }, 180_000);

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it("avoids loading Session content blobs and redundant Session accountId SELECT during archive and unarchive", async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "Archive Cost Owner", username: "archive-cost-owner" },
        });
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: randomUUID(),
                metadata: JSON.stringify({ path: "/tmp/archive-cost", host: "localhost", pad: "x".repeat(4096) }),
                agentState: JSON.stringify({ controlledByUser: false, pad: "y".repeat(4096) }),
                metadataLayoutVersion: 1,
                ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
                encryptionMode: "plain",
                active: false,
            },
        });

        await withAuthenticatedTestApp(registerSessionArchiveRoutes, async (app) => {
            const headers = {
                "x-test-user-id": owner.id,
                "x-happier-account-stored-content-protocol": "4",
            };

            observedStatements.length = 0;
            const archiveMeasured = await captureSqlTelemetry(() =>
                app.inject({
                    method: "POST",
                    url: `/v2/sessions/${session.id}/archive`,
                    headers,
                    payload: {},
                }),
            );
            expect(archiveMeasured.result.statusCode, archiveMeasured.result.body).toBe(200);
            expect(archiveMeasured.result.json()).toMatchObject({ success: true, archivedAt: expect.any(Number) });

            const archiveSql = [...observedStatements];
            expect(archiveSql.length).toBeGreaterThan(0);
            const archiveBlobQueries = archiveSql.filter((sql) => touchesSessionTable(sql) && selectsSessionContentBlobs(sql));
            const archiveStandaloneAccountIdSelects = archiveSql.filter(isStandaloneSessionAccountIdSelect);
            expect(archiveBlobQueries).toEqual([]);
            expect(archiveStandaloneAccountIdSelects).toEqual([]);

            observedStatements.length = 0;
            const unarchiveMeasured = await captureSqlTelemetry(() =>
                app.inject({
                    method: "POST",
                    url: `/v2/sessions/${session.id}/unarchive`,
                    headers,
                }),
            );
            expect(unarchiveMeasured.result.statusCode, unarchiveMeasured.result.body).toBe(200);
            expect(unarchiveMeasured.result.json()).toEqual({ success: true, archivedAt: null });

            const unarchiveSql = [...observedStatements];
            expect(unarchiveSql.length).toBeGreaterThan(0);
            const unarchiveBlobQueries = unarchiveSql.filter((sql) => touchesSessionTable(sql) && selectsSessionContentBlobs(sql));
            expect(unarchiveBlobQueries).toEqual([]);
        });
    });
});

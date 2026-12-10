import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as inTx from "@/storage/inTx";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { currentAccountStoredContentCompatibilityHeaders } from "@/app/api/testkit/accountStoredContentCompatibility";
import { registerSessionEvidenceRoute } from "./registerSessionEvidenceRoute";
import { projectUsageAnalyticsBatch } from "./readUsageAnalyticsBatch";
import { getUsageAnalyticsQueryRequestKey, UsageAnalyticsQueryRequestSchema, type UsageAnalyticsQueryRequest } from "@happier-dev/protocol/usage/usageAnalyticsContracts";
import { normalizeUsageQuery } from "@happier-dev/protocol/inputs/usageQuery";
import { USAGE_SESSION_EVIDENCE_PATH } from "@happier-dev/protocol/usage/usageSessionEvidence";

describe("W76 J5e Server Usage SQL & Batch CPU cost contracts", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "w76-cost-srv-",
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" },
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });
    afterEach(() => { vi.restoreAllMocks(); });

    it("skips the empty subject-selection transaction when sessionIds are explicit and short-circuits empty ids with 0 transactions", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                tag: "w76-cost-session",
                metadata: JSON.stringify({ path: "/tmp/w76", host: "test" }),
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                encryptionMode: "plain",
            },
        });
        const query = normalizeUsageQuery({
            period: { relative: "7days" },
            granularity: "day",
            includeSessionEvidence: false,
            includeTranscriptEvidence: false,
        });
        const headers = { "x-test-user-id": owner.id, ...currentAccountStoredContentCompatibilityHeaders };

        await withAuthenticatedTestApp(
            (app) => { registerSessionEvidenceRoute(app); },
            async (app) => {
                const txSpyEmpty = vi.spyOn(inTx, "inReadSnapshot");
                const emptyRes = await app.inject({
                    method: "POST",
                    url: USAGE_SESSION_EVIDENCE_PATH,
                    headers,
                    payload: { nowMs: Date.now(), requests: [{ query, sessionIds: [] }] },
                });
                expect(emptyRes.statusCode).toBe(200);
                expect(emptyRes.json()).toMatchObject({ requests: [{ sessionIds: [] }], results: [] });
                expect(txSpyEmpty).toHaveBeenCalledTimes(0);
                txSpyEmpty.mockRestore();

                const txSpyExplicit = vi.spyOn(inTx, "inReadSnapshot");
                const explicitRes = await app.inject({
                    method: "POST",
                    url: USAGE_SESSION_EVIDENCE_PATH,
                    headers,
                    payload: { nowMs: Date.now(), requests: [{ query, sessionIds: [session.id] }] },
                });
                expect(explicitRes.statusCode).toBe(200);
                const body = explicitRes.json();
                expect(body.requests[0].sessionIds).toEqual([session.id]);
                expect(body.results).toHaveLength(1);
                expect(body.results[0].sessionId).toBe(session.id);
                expect(txSpyExplicit).toHaveBeenCalledTimes(1);
            },
        );
    });

    it("computes canonical batch query keys once per query instead of repeatedly re-serializing across projection phases", async () => {
        const queries: UsageAnalyticsQueryRequest[] = [
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1700000000000, endMs: 1700604800000 }, granularity: "day", includeSeries: true }),
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1700000000000, endMs: 1700604800000 }, granularity: "day", includeInsights: true }),
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1700000000000, endMs: 1700604800000 }, granularity: "day", includeSeries: true, includeInsights: true }),
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1700000000000, endMs: 1700604800000 }, granularity: "day", includeInsights: true, includePriceCatalog: true }),
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1700000000000, endMs: 1700604800000 }, granularity: "hour", includeSeries: true }),
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1698000000000, endMs: 1700604800000 }, granularity: "day", includeSeries: true }),
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1698000000000, endMs: 1700604800000 }, granularity: "day", includeInsights: true }),
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1698000000000, endMs: 1700604800000 }, granularity: "day", includeSeries: true, includeInsights: true }),
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1698000000000, endMs: 1700604800000 }, granularity: "week", includeSeries: true }),
            UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 1698000000000, endMs: 1700604800000 }, granularity: "day" }),
        ];
        const snapshots = new Map<string, any>();
        for (const q of queries) {
            snapshots.set(getUsageAnalyticsQueryRequestKey(q), {
                rows: [], legacyReports: [], priceCatalog: { models: [], fetchedAtMs: 0 }, messageCountsBySession: undefined,
            });
        }
        const stringifySpy = vi.spyOn(JSON, "stringify");
        const res = await projectUsageAnalyticsBatch(
            { snapshots, priceCatalog: { models: [], fetchedAtMs: 0 } as any },
            queries,
            false,
            false,
        );
        expect(res.results).toHaveLength(10);
        expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(45);
    });
});

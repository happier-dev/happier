import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import {
    prepareScopedUsageReplayBasis,
    selectScopedUsageReplayContext,
    toScopedUsageReplayFact,
    usageAccountingSubjectKey,
} from "@/app/usage/query/resolveScopedUsageContributions";
import type { ScopedUsageEvidenceRow } from "@/app/usage/query/scopedUsageEventRow";

import { readOperatorEconomicsOverview, readOperatorEconomicsPeriod } from "./operatorEconomicsRead";

const cloudEnv = { HAPPIER_PLANS__CONFIG: "cloud" };

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    const normalizedVerb = verb.toUpperCase();
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb.toUpperCase() === normalizedVerb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("Operator Economics & Scoped Usage replay cost contract (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w35b-econ-usage-cost-",
            initAuth: false,
        });
    }, 180_000);

    afterEach(async () => {
        await db.voiceConversation.deleteMany();
        await db.accountDailyCostRollup.deleteMany();
        await db.operatorCostRateVersion.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        if (harness) await harness.close();
    });

    it("replaces 400-way OR rollup lookups with bounded range queries and preserves exact late-settlement totals across 50x28d + 1,000 voice rows", async () => {
        await db.operatorCostRateVersion.create({
            data: {
                version: 1,
                createdAt: new Date("2026-01-01T00:00:00.000Z"),
                rates: {
                    v: 1,
                    voice: {
                        inputPerMillionTokens: 2,
                        cachedInputPerMillionTokens: 0.5,
                        outputPerMillionTokens: 8,
                        sttPerMinute: 0.2,
                        ttsPerMillionCharacters: 10,
                    },
                    storageUsdPerGiBMonth: 1,
                },
            },
        });

        const accountIds = Array.from({ length: 50 }, (_, i) => `econ-acc-${String(i).padStart(2, "0")}-${randomUUID().slice(0, 6)}`);
        await db.account.createMany({
            data: accountIds.map((id) => ({ id, publicKey: `pk-${id}` })),
        });

        const days = Array.from({ length: 28 }, (_, d) => `2026-02-${String(d + 1).padStart(2, "0")}`);
        const rollups = accountIds.flatMap((accountId) =>
            days.map((dayKey, dayIndex) => ({
                accountId,
                dayKey,
                voiceCents: 20,
                voiceConversationCount: dayIndex < 20 ? 1 : 0,
                storageCents: 5,
                totalCents: 25,
                measuredMask: 7,
            })),
        );
        await db.accountDailyCostRollup.createMany({ data: rollups });

        // 1,000 voice rows across 50 accounts × 20 days (1,000 unique (accountId, dayKey) pairs -> previously 3x 400-way OR queries!).
        // Each conversation costs $0.20 (20 cents) except day 20 adds a late extra $0.20 (40 cents total on day 20).
        const voiceRows = [];
        for (let a = 0; a < 50; a += 1) {
            for (let d = 0; d < 20; d += 1) {
                voiceRows.push({
                    accountId: accountIds[a]!,
                    providerId: "fixture",
                    providerConversationId: `vc-${a}-${d}-${randomUUID().slice(0, 6)}`,
                    durationSeconds: 60,
                    createdAt: new Date(`${days[d]!}T12:00:00.000Z`),
                    providerUsage: {
                        inputTokens: 0,
                        cachedInputTokens: 0,
                        outputTokens: 0,
                        sttAudioBytes: 48_000 * 60,
                        ttsCharacters: 0,
                        llmUsageIncomplete: false,
                    },
                });
            }
        }
        // Late extra voice row on day 19 for account 0 (+20 cents over rollup)
        voiceRows.push({
            accountId: accountIds[0]!,
            providerId: "fixture",
            providerConversationId: `vc-late-${randomUUID().slice(0, 6)}`,
            durationSeconds: 60,
            createdAt: new Date(`${days[19]!}T15:00:00.000Z`),
            providerUsage: {
                inputTokens: 0,
                cachedInputTokens: 0,
                outputTokens: 0,
                sttAudioBytes: 48_000 * 60,
                ttsCharacters: 0,
                llmUsageIncomplete: false,
            },
        });
        await db.voiceConversation.createMany({ data: voiceRows });

        const overviewCaptured = await captureSqlTelemetry(() =>
            readOperatorEconomicsOverview(cloudEnv, "2026-02-01", "2026-03-01"),
        );
        const periodCaptured = await captureSqlTelemetry(() =>
            readOperatorEconomicsPeriod(cloudEnv, "2026-02-01", "2026-03-01"),
        );

        // Total voice cents = 50 * 28 * 20 + 20 (late) = 28,020; storage = 50 * 28 * 5 = 7,000; total = 35,020.
        expect(overviewCaptured.result.costs).toMatchObject({
            voiceCents: 28_020,
            storageCents: 7_000,
            totalCents: 35_020,
        });
        const acc0 = periodCaptured.result.costs.find((c) => c.accountId === accountIds[0]);
        expect(acc0).toMatchObject({ voiceCents: 28 * 20 + 20, storageCents: 28 * 5, totalCents: 28 * 25 + 20 });

        // Cost contract: 1 single VoiceConversation scan (<= 1 for 1,001 rows) + 1 bounded AccountDailyCostRollup lookup (not 3x 400-way OR!).
        // Total physical SQL including BEGIN/COMMIT is <= 10 (down from 12-14 with multi-page scans + 3x 400-way OR).
        expect(countTableVerb(periodCaptured.summary!, "select", "VoiceConversation")).toBeLessThanOrEqual(2);
        expect(countTableVerb(periodCaptured.summary!, "select", "AccountDailyCostRollup")).toBeLessThanOrEqual(2);
        expect(periodCaptured.summary!.sqlCount).toBeLessThanOrEqual(10);
    });

    it("keeps usageAccountingSubjectKey collision-free across null, empty string, NUL, SOH, and speeds up 2,000-row replay CPU", () => {
        const makeRow = (overrides: Partial<ScopedUsageEvidenceRow> & { id: string }): ScopedUsageEvidenceRow => ({
            sessionId: null,
            observedAt: new Date("2026-02-01T12:00:00.000Z"),
            createdAt: new Date("2026-02-01T12:00:00.000Z"),
            agentId: null,
            backendMode: null,
            modelId: null,
            projectKey: null,
            workspaceId: null,
            machineId: null,
            source: "runtime",
            metadata: { diagnostic: "plain-row-no-accounting" },
            scope: "turn_delta",
            isCumulative: false,
            teamCredentialResourceId: null,
            teamCredentialActorAccountId: null,
            teamCredentialExternalApiKeyId: null,
            teamCredentialSourceCredentialId: null,
            accountingEvidence: undefined as unknown as ScopedUsageEvidenceRow["accountingEvidence"],
            ...overrides,
        });

        // Delimiter safety & collision-freedom invariants:
        const keyNullAgent = usageAccountingSubjectKey(makeRow({ id: "1", sessionId: "s1", agentId: null }));
        const keyEmptyAgent = usageAccountingSubjectKey(makeRow({ id: "2", sessionId: "s1", agentId: "" }));
        const keySohAgent = usageAccountingSubjectKey(makeRow({ id: "3", sessionId: "s1", agentId: "\x01" }));
        const keyNulSplitA = usageAccountingSubjectKey(makeRow({ id: "4", sessionId: "a\x00b", agentId: "c" }));
        const keyNulSplitB = usageAccountingSubjectKey(makeRow({ id: "5", sessionId: "a", agentId: "b\x00c" }));
        const allKeys = new Set([keyNullAgent, keyEmptyAgent, keySohAgent, keyNulSplitA, keyNulSplitB]);
        expect(allKeys.size).toBe(5);

        // Equivalent rows still produce identical keys (including toScopedUsageReplayFact).
        const rowA = makeRow({ id: "a", sessionId: "sess-1", agentId: "claude" });
        const rowB = makeRow({ id: "b", sessionId: "sess-1", agentId: "claude" });
        expect(usageAccountingSubjectKey(rowA)).toBe(usageAccountingSubjectKey(rowB));
        expect(toScopedUsageReplayFact(rowA).subjectKey).toBe(usageAccountingSubjectKey(rowA));

        // 2,000-row × 20 replay CPU contract (W34-H baseline was 118.73ms).
        const rows = Array.from({ length: 2_000 }, (_, i) =>
            makeRow({
                id: `evt-${String(i).padStart(4, "0")}`,
                sessionId: `sess-${i % 40}`,
                agentId: i % 2 === 0 ? "claude" : "codex",
                observedAt: new Date(1_770_000_000_000 + i * 1_000),
                createdAt: new Date(1_770_000_000_000 + i * 1_000),
            }),
        );
        // Warmup
        selectScopedUsageReplayContext(prepareScopedUsageReplayBasis(rows), 1_770_001_000_000);
        const stringifySpy = vi.spyOn(JSON, "stringify");
        const t0 = performance.now();
        let selectedCount = 0;
        for (let iter = 0; iter < 20; iter += 1) {
            const basis = prepareScopedUsageReplayBasis(rows);
            const ctx = selectScopedUsageReplayContext(basis, 1_770_001_000_000);
            selectedCount = ctx.selectedEventIds.size;
        }
        const elapsedMs = performance.now() - t0;
        expect(selectedCount).toBe(2_000);
        // Deterministic structural proof: zero JSON.stringify tuple allocations across 40,000 row passes.
        expect(stringifySpy).not.toHaveBeenCalled();
        stringifySpy.mockRestore();
        // Generous non-flaky ceiling (W34-H baseline was 118.73ms on nl1; optimized runs ~12-34ms even under load).
        expect(elapsedMs).toBeLessThan(80);
    });
});

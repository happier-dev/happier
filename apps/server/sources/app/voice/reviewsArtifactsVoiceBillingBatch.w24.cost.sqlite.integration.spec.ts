import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import { encodeArtifactKindV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { updateArtifactHintsBatch } from "@/app/artifacts/artifactWriteService";
import type { PolarClient } from "@/app/billing/polarClient";
import { reconcileBillingForRef } from "@/app/billing/reconcileBilling";
import { eventRouter } from "@/app/events/connectionEventRouter";
import { readHostedVoiceQuota } from "./hostedVoiceQuota";
import { readKnownVoicePackOrderIds } from "./voicePackLedger";
import { resolveVoiceQuotaWindow } from "./voiceQuotaWindow";

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>;

function countTableVerb(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

type MeasuredRun<T> = Readonly<{
    result: T;
    summary: TelemetrySummary;
    maxConcurrentTxOps: number;
    overlaps: readonly string[];
    requests: readonly Readonly<{ model?: string; action: string; transactionId?: string }>[];
}>;

async function measureTxAndSqlTelemetry<T>(label: string, fn: () => Promise<T>): Promise<MeasuredRun<T>> {
    const inFlightByTx = new Map<string, string[]>();
    let maxConcurrentTxOps = 0;
    const overlaps: string[] = [];
    const requests: Array<Readonly<{ model?: string; action: string; transactionId?: string }>> = [];

    const stop = observeSqliteRequests({
        before: (req) => {
            requests.push({ model: req.model, action: req.action, transactionId: req.transactionId });
            if (!req.transactionId) return;
            const opName = `${req.model ?? "raw"}.${req.action}`;
            const active = inFlightByTx.get(req.transactionId) ?? [];
            active.push(opName);
            inFlightByTx.set(req.transactionId, active);
            if (active.length > maxConcurrentTxOps) {
                maxConcurrentTxOps = active.length;
            }
            if (active.length > 1) {
                overlaps.push(`${label} tx=${req.transactionId} concurrent=${active.length} [${active.join(", ")}]`);
            }
        },
        after: (req) => {
            if (!req.transactionId) return;
            const active = inFlightByTx.get(req.transactionId);
            if (!active || active.length === 0) return;
            const opName = `${req.model ?? "raw"}.${req.action}`;
            const idx = active.lastIndexOf(opName);
            if (idx >= 0) active.splice(idx, 1);
            else active.pop();
        },
    });

    try {
        const captured = await captureSqlTelemetry(fn);
        if (!captured.summary) {
            throw new Error(`Expected SQL telemetry summary for ${label}`);
        }
        return {
            result: captured.result,
            summary: captured.summary,
            maxConcurrentTxOps,
            overlaps,
            requests,
        };
    } finally {
        stop();
    }
}

describe("Wave-24 artifact hints, voice ledger/quota, and billing batching (SQLite)", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w24-3-art-voi-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
        });
    }, 180_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness?.resetDbTables([
            () => db.voicePackCreditEntry.deleteMany(),
            () => db.voiceConversation.deleteMany(),
            () => db.voiceSessionLease.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.simpleCache.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it("groups and deduplicates approval session wakes per owner in updateArtifactHintsBatch", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-art-owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const session1 = await db.session.create({
            data: { accountId: owner.id, tag: `w24-appr-s1-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const session2 = await db.session.create({
            data: { accountId: owner.id, tag: `w24-appr-s2-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const plainBytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const approvalKind = encodeArtifactKindV1({ kind: "other", kindHint: "approval_request.v1" });
        const artifactIds: string[] = [];
        for (let i = 0; i < 8; i += 1) {
            const id = randomUUID();
            const approvalSessionId = i % 2 === 0 ? session1.id : session2.id;
            artifactIds.push(id);
            await db.artifact.create({
                data: {
                    id,
                    accountId: owner.id,
                    kind: null,
                    headerVersion: 1,
                    header: plainBytes({
                        kind: "approval_request.v1",
                        approvalStatus: "open",
                        sessionId: approvalSessionId,
                    }),
                    body: plainBytes({}),
                    dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                },
            });
        }

        const emitSpy = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => undefined);
        const measured = await measureTxAndSqlTelemetry("updateArtifactHintsBatch:8-approvals", () =>
            updateArtifactHintsBatch({
                actorUserId: owner.id,
                items: artifactIds.map((artifactId, index) => ({
                    artifactId,
                    kind: approvalKind,
                    approvalState: "open" as const,
                    approvalSessionId: index % 2 === 0 ? session1.id : session2.id,
                    expectedHeaderVersion: 1,
                })),
            }),
        );

        expect(measured.result).toMatchObject(artifactIds.map(() => ({ ok: true, didWrite: true })));
        expect(countTableVerb(measured.summary, "SELECT", "Session")).toBe(3);
        expect(measured.requests.filter((r) => r.model === "Session" && r.action === "findMany")).toHaveLength(1);

        const sessionChanges = await db.accountChange.findMany({
            where: { accountId: owner.id, kind: "session", entityId: { in: [session1.id, session2.id] } },
            select: { entityId: true },
        });
        expect(sessionChanges.map((row) => row.entityId).sort()).toEqual([session1.id, session2.id].sort());

        const sessionWakes = emitSpy.mock.calls.filter(
            ([arg]) => arg.recipientFilter?.type === "all-interested-in-session",
        );
        expect(sessionWakes).toHaveLength(2);
    });

    it("batches known voice pack order IDs across multi-ref reconcileBillingForRef into 1 groupBy query", async () => {
        const accounts = await Promise.all(
            Array.from({ length: 5 }, (_, idx) =>
                db.account.create({
                    data: { publicKey: `pk-bill-${idx}-${randomUUID()}`, encryptionMode: "plain" },
                    select: { id: true },
                }),
            ),
        );
        const [dest, src1, src2, src3, src4] = accounts as [
            { id: string },
            { id: string },
            { id: string },
            { id: string },
            { id: string },
        ];
        await db.voicePackCreditEntry.createMany({
            data: [
                { key: `polar:voice-pack:ord-dest-1`, accountId: dest.id, polarOrderId: "ord-dest-1", seconds: 600 },
                { key: `polar:voice-pack:ord-dest-1:correction:1`, accountId: dest.id, polarOrderId: "ord-dest-1", seconds: -100 },
                { key: `voice:lease:debit-1`, accountId: dest.id, polarOrderId: null, seconds: -30 },
                { key: `polar:voice-pack:ord-src1-1`, accountId: src1.id, polarOrderId: "ord-src1-1", seconds: 300 },
                { key: `polar:voice-pack:ord-src3-1`, accountId: src3.id, polarOrderId: "ord-src3-1", seconds: 900 },
            ],
        });

        expect([...await readKnownVoicePackOrderIds(dest.id)].sort()).toEqual(["ord-dest-1"]);
        expect(await readKnownVoicePackOrderIds(src2.id)).toEqual([]);

        const env = { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) };
        const polar: PolarClient = {
            listSubscriptionsForRef: async () => [],
            listOrdersForRef: async () => [],
        };
        const measured = await measureTxAndSqlTelemetry("reconcileBillingForRef:5-refs", () =>
            reconcileBillingForRef(dest.id, { env, polar }, [src1.id, src2.id, src3.id, src4.id]),
        );

        expect(measured.result).toEqual({ changed: false });
        const voicePackGroupBys = measured.requests.filter(
            (req) => req.model === "VoicePackCreditEntry" && req.action === "groupBy",
        );
        expect(voicePackGroupBys).toHaveLength(1);
    });

    it("serializes raw-SQL monthly conversation and unsettled lease reads in readHostedVoiceQuota", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-voice-quota-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const now = new Date("2026-07-15T12:00:00.000Z");
        const { periodKey } = resolveVoiceQuotaWindow(now);
        await db.voiceConversation.create({
            data: {
                accountId: account.id,
                providerId: "elevenlabs_agents",
                providerConversationId: `conv-${randomUUID()}`,
                durationSeconds: 45,
                grantPeriodKey: periodKey,
                grantedBy: "free",
            },
        });
        await db.voiceSessionLease.create({
            data: {
                accountId: account.id,
                periodKey,
                grantedBy: "free",
                reservedSeconds: 60,
                expiresAt: new Date(now.getTime() + 60_000),
            },
        });

        const env: NodeJS.ProcessEnv = {
            VOICE_FREE_MINUTES_PER_MONTH: "20",
            VOICE_MAX_SESSION_SECONDS: "600",
        };
        const measured = await measureTxAndSqlTelemetry("readHostedVoiceQuota", () =>
            inTx((tx) => readHostedVoiceQuota(tx, account.id, env, now)),
        );

        expect(measured.result.ok).toBe(true);
        if (!measured.result.ok) throw new Error("expected ok voice quota");
        expect(measured.result.monthlyUsedSeconds).toBe(105);
        expect(measured.result.activeSessions).toBe(1);
        expect(measured.result.balance.remainingSeconds).toBe(1095);
        expect(measured.maxConcurrentTxOps, JSON.stringify(measured.overlaps)).toBe(1);
    });
});

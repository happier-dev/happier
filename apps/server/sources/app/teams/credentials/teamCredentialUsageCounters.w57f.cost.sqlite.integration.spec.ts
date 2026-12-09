import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE } from "@/app/usage/usageSourceClassifier";
import {
    evaluateTeamCredentialUsageCountersInTx,
    refreshTeamCredentialUsageCountersInTx,
} from "./teamCredentialUsageCounters";
import { TEAM_CREDENTIAL_USAGE_LIMIT_SELECT } from "./teamCredentialUsageLimitEvaluation";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("W57-F Seam B: Credential counter replay cost contract", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w57f-seamb-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 300_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    afterEach(async () => {
        await db.sessionTurn.deleteMany();
        await db.usageEvent.deleteMany();
        await db.usageAccountingProjection.deleteMany();
        await db.teamCredentialUsageLimit.deleteMany();
        await db.teamCredentialResource.deleteMany();
        await db.team.deleteMany();
        await db.session.deleteMany();
        await db.account.deleteMany();
    });

    it("reconstructs multi-period day/week/month counters in one UsageEvent replay and skips unused group/turn queries", async () => {
        const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const actor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "W57F Counter Team" } });
        const session = await db.session.create({
            data: { accountId: actor.id, tag: `w57f-sess-${randomUUID()}`, metadata: "{}" },
        });
        const now = new Date("2026-12-09T12:00:00.000Z");
        const createdAt = new Date("2026-12-01T00:00:00.000Z");

        const binding = (id: string) => JSON.stringify({
            v: 1,
            kind: "provider_connection",
            connectionId: id,
            connectionSecurityFingerprint: `connection-security:v1:${id}`,
            credentialSlotId: "apiKey",
        });
        const tokenResource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: storedPlainPrivateLabel("Token Resource"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                sourceBindingJson: binding("conn-tok"),
            },
        });
        const reqResource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: storedPlainPrivateLabel("Request Resource"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                sourceBindingJson: binding("conn-req"),
            },
        });

        await db.teamCredentialUsageLimit.createMany({
            data: (["day", "week", "month"] as const).flatMap((period) => [
                {
                    resourceId: tokenResource.id,
                    subjectKind: "resource",
                    subjectId: "",
                    period,
                    metric: "total_tokens",
                    maximum: "100000",
                    enabled: true,
                    createdAt,
                },
                {
                    resourceId: reqResource.id,
                    subjectKind: "resource",
                    subjectId: "",
                    period,
                    metric: "inference_requests",
                    maximum: "50",
                    enabled: true,
                    createdAt,
                },
            ]),
        });

        await db.sessionTurn.create({
            data: {
                sessionId: session.id,
                turnId: "turn-1",
                status: "completed",
                startedAt: BigInt(now.getTime() - 10_000),
                updatedAt: BigInt(now.getTime() - 5_000),
            },
        });
        await db.usageEvent.createMany({
            data: [
                {
                    id: `ue-tok-1-${randomUUID()}`,
                    accountId: actor.id,
                    sessionId: session.id,
                    turnId: "turn-1",
                    observedAt: new Date(now.getTime() - 5_000),
                    agentId: "test",
                    scope: "turn_delta",
                    source: "runtime",
                    isCumulative: false,
                    totalTokens: 1200,
                    inputTokens: 800,
                    outputTokens: 400,
                    teamCredentialResourceId: tokenResource.id,
                    teamCredentialActorAccountId: actor.id,
                    credentialDeliveryMode: "brokered",
                },
                {
                    id: `ue-req-1-${randomUUID()}`,
                    accountId: actor.id,
                    sessionId: session.id,
                    turnId: "turn-1",
                    observedAt: new Date(now.getTime() - 4_000),
                    agentId: "test",
                    scope: "request",
                    source: TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
                    isCumulative: false,
                    requestCount: 1,
                    teamCredentialResourceId: reqResource.id,
                    teamCredentialActorAccountId: actor.id,
                    credentialDeliveryMode: "brokered",
                },
            ],
        });

        const tokenLimits = await db.teamCredentialUsageLimit.findMany({
            where: { resourceId: tokenResource.id },
            select: TEAM_CREDENTIAL_USAGE_LIMIT_SELECT,
        });
        const reqLimits = await db.teamCredentialUsageLimit.findMany({
            where: { resourceId: reqResource.id },
            select: TEAM_CREDENTIAL_USAGE_LIMIT_SELECT,
        });

        const tokenEval = await captureSqlTelemetry(() =>
            inTx((tx) => evaluateTeamCredentialUsageCountersInTx(tx, {
                resourceId: tokenResource.id,
                custodianAccountId: custodian.id,
                actorAccountId: actor.id,
                limits: tokenLimits,
                currentGroupIds: [],
                now,
            })),
        );
        expect(tokenEval.result.ok).toBe(true);
        if (tokenEval.result.ok) {
            expect(tokenEval.result.applied.map((a) => a.recorded)).toEqual([1200, 1200, 1200]);
        }
        const tokenMetrics = {
            sql: tokenEval.summary!.sqlCount,
            orm: tokenEval.summary!.ormCount,
            usageEventSelects: countTableVerb(tokenEval.summary!, "SELECT", "UsageEvent"),
            groupAttrSelects: countTableVerb(tokenEval.summary!, "SELECT", "UsageEventTeamCredentialGroupAttribution"),
            sessionTurnSelects: countTableVerb(tokenEval.summary!, "SELECT", "SessionTurn"),
            projInserts: countTableVerb(tokenEval.summary!, "INSERT", "UsageAccountingProjection"),
            projUpdates: countTableVerb(tokenEval.summary!, "UPDATE", "UsageAccountingProjection"),
        };
        console.log("[W57F-METRIC] SeamB token3Periods:", JSON.stringify(tokenMetrics));

        const reqEval = await captureSqlTelemetry(() =>
            inTx((tx) => evaluateTeamCredentialUsageCountersInTx(tx, {
                resourceId: reqResource.id,
                custodianAccountId: custodian.id,
                actorAccountId: actor.id,
                limits: reqLimits,
                currentGroupIds: [],
                now,
            })),
        );
        expect(reqEval.result.ok).toBe(true);
        if (reqEval.result.ok) {
            expect(reqEval.result.applied.map((a) => a.recorded)).toEqual([1, 1, 1]);
        }
        const reqMetrics = {
            sql: reqEval.summary!.sqlCount,
            orm: reqEval.summary!.ormCount,
            usageEventSelects: countTableVerb(reqEval.summary!, "SELECT", "UsageEvent"),
            groupAttrSelects: countTableVerb(reqEval.summary!, "SELECT", "UsageEventTeamCredentialGroupAttribution"),
            sessionTurnSelects: countTableVerb(reqEval.summary!, "SELECT", "SessionTurn"),
            projInserts: countTableVerb(reqEval.summary!, "INSERT", "UsageAccountingProjection"),
            projUpdates: countTableVerb(reqEval.summary!, "UPDATE", "UsageAccountingProjection"),
        };
        console.log("[W57F-METRIC] SeamB req3Periods:", JSON.stringify(reqMetrics));

        const refreshRun = await captureSqlTelemetry(() =>
            inTx((tx) => refreshTeamCredentialUsageCountersInTx(tx, {
                resourceIds: [tokenResource.id],
                changedObservedAts: [now],
            })),
        );
        const refreshMetrics = {
            sql: refreshRun.summary!.sqlCount,
            orm: refreshRun.summary!.ormCount,
            usageEventSelects: countTableVerb(refreshRun.summary!, "SELECT", "UsageEvent"),
            groupAttrSelects: countTableVerb(refreshRun.summary!, "SELECT", "UsageEventTeamCredentialGroupAttribution"),
            projInserts: countTableVerb(refreshRun.summary!, "INSERT", "UsageAccountingProjection"),
            projUpdates: countTableVerb(refreshRun.summary!, "UPDATE", "UsageAccountingProjection"),
        };
        console.log("[W57F-METRIC] SeamB refresh3Periods:", JSON.stringify(refreshMetrics));

        expect(tokenMetrics.usageEventSelects).toBeLessThanOrEqual(2);
        expect(tokenMetrics.groupAttrSelects).toBe(0);
        expect(tokenMetrics.projInserts + tokenMetrics.projUpdates).toBeLessThanOrEqual(2);
        expect(reqMetrics.usageEventSelects).toBe(1);
        expect(reqMetrics.groupAttrSelects).toBe(0);
        expect(reqMetrics.sessionTurnSelects).toBe(0);
        expect(reqMetrics.projInserts + reqMetrics.projUpdates).toBeLessThanOrEqual(2);
        expect(refreshMetrics.usageEventSelects).toBeLessThanOrEqual(2);
        expect(refreshMetrics.projInserts + refreshMetrics.projUpdates).toBeLessThanOrEqual(2);
    });
});

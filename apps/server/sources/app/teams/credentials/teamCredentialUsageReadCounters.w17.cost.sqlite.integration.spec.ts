import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resolveUsageBucketBounds } from "@happier-dev/protocol/usage/usageCalendar";

import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE } from "@/app/usage/usageSourceClassifier";
import {
    recordTeamCredentialAdmissionUsageEventInTx,
    recordTeamCredentialExternalTerminalUsageEventInTx,
} from "@/app/usage/usageWriteService";
import { queryTeamCredentialUsage } from "./resourceUsage";
import { listTeamCredentialUsageLimitsInTx } from "./resourceLimits";
import { evaluateTeamCredentialUsageCountersInTx } from "./teamCredentialUsageCounters";
import {
    evaluateTeamCredentialUsageAdmissionLimitsInTx,
    projectTeamCredentialUsageLimitsInTx,
} from "./teamCredentialUsageLimits";
import { parseUsageLimitRows, TEAM_CREDENTIAL_USAGE_LIMIT_SELECT } from "./teamCredentialUsageLimitEvaluation";

const TEST_AUTHENTICATION = {
    env: process.env,
    authenticationAuthority: "present_user",
    authenticationEvidence: [],
} as const;

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function sourceBinding(connectionId: string): string {
    return JSON.stringify({
        v: 1,
        kind: "provider_connection",
        connectionId,
        connectionSecurityFingerprint: `connection-security:v1:${connectionId}`,
        credentialSlotId: "apiKey",
    });
}

describe("W17 Team credential usage read counters and session breakdown cost contracts", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w17-teamcred-usage-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    afterEach(async () => {
        await db.usageEventTeamCredentialGroupAttribution.deleteMany();
        await db.sessionTurn.deleteMany();
        await db.usageEvent.deleteMany();
        await db.usageAccountingProjection.deleteMany();
        await db.teamCredentialUsageLimit.deleteMany();
        await db.teamCredentialResource.deleteMany();
        await db.teamGroupMembership.deleteMany();
        await db.teamGroup.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.sessionGrant.deleteMany();
        await db.session.deleteMany();
        await db.account.deleteMany();
    });

    it("reuses teamSpend counters in projectTeamCredentialUsageLimitsInTx and queryTeamCredentialUsage with exact DB parity and uninitialized fallback", async () => {
        const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const member = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "W17 Read Counter Team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner", status: "active" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member", status: "active" } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("W17 Budget Group") } });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id, nativeContribution: true },
        });

        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: storedPlainPrivateLabel("W17 Counter Resource"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "team_context_required",
                allMembersDeliveryMode: "brokered",
                sourceBindingJson: sourceBinding("conn-w17-counters"),
            },
        });
        const session = await db.session.create({
            data: { accountId: member.id, tag: `w17-sess-${randomUUID()}`, metadata: "{}", encryptionMode: "plain" },
        });

        const now = new Date();
        const dayBounds = resolveUsageBucketBounds("day", now.getTime(), 0);
        const monthBounds = resolveUsageBucketBounds("month", now.getTime(), 0);
        const createdAt = (offsetMs: number) => new Date(monthBounds.bucketStartMs - 5_000 + offsetMs);
        const observedAt = new Date(Math.max(dayBounds.bucketStartMs, now.getTime() - 1_000));

        await db.sessionTurn.create({
            data: {
                sessionId: session.id,
                turnId: "w17-turn-1",
                status: "completed",
                startedAt: BigInt(observedAt.getTime()),
                updatedAt: BigInt(observedAt.getTime()),
            },
        });

        const resourceTokensLimit = await db.teamCredentialUsageLimit.create({
            data: {
                resourceId: resource.id,
                subjectKind: "resource",
                subjectId: "",
                period: "month",
                metric: "total_tokens",
                maximum: "100000",
                enabled: true,
                createdAt: createdAt(0),
            },
        });
        const eachMemberReqLimit = await db.teamCredentialUsageLimit.create({
            data: {
                resourceId: resource.id,
                subjectKind: "each_member",
                subjectId: "",
                period: "day",
                metric: "inference_requests",
                maximum: "100",
                enabled: true,
                createdAt: createdAt(1_000),
            },
        });
        const teamMemberCostLimit = await db.teamCredentialUsageLimit.create({
            data: {
                resourceId: resource.id,
                subjectKind: "team_member",
                subjectId: member.id,
                period: "week",
                metric: "cost_usd",
                maximum: "50",
                enabled: true,
                createdAt: createdAt(2_000),
            },
        });
        const groupTokensLimit = await db.teamCredentialUsageLimit.create({
            data: {
                resourceId: resource.id,
                subjectKind: "team_group",
                subjectId: group.id,
                period: "month",
                metric: "total_tokens",
                maximum: "100000",
                enabled: true,
                createdAt: createdAt(3_000),
            },
        });
        const disabledDayTokensLimit = await db.teamCredentialUsageLimit.create({
            data: {
                resourceId: resource.id,
                subjectKind: "resource",
                subjectId: "",
                period: "day",
                metric: "total_tokens",
                maximum: "100000",
                enabled: false,
                createdAt: createdAt(4_000),
            },
        });

        // Seed 20 historical UsageEvents (10 admissions with group attribution + 10 priced token observations).
        const admissionEventIds: string[] = [];
        for (let i = 0; i < 10; i++) {
            const admissionId = `w17-adm-${i}-${randomUUID()}`;
            admissionEventIds.push(admissionId);
            await db.usageEvent.create({
                data: {
                    id: admissionId,
                    accountId: member.id,
                    sessionId: session.id,
                    turnId: "w17-turn-1",
                    observedAt,
                    agentId: "codex",
                    scope: "request",
                    source: TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
                    isCumulative: false,
                    requestCount: 1,
                    teamCredentialResourceId: resource.id,
                    teamCredentialActorAccountId: member.id,
                    credentialDeliveryMode: "brokered",
                },
            });
            await db.usageEvent.create({
                data: {
                    id: `w17-tok-${i}-${randomUUID()}`,
                    accountId: member.id,
                    sessionId: session.id,
                    turnId: "w17-turn-1",
                    observedAt,
                    agentId: "codex",
                    scope: "turn_delta",
                    source: "runtime",
                    isCumulative: false,
                    inputTokens: 100,
                    outputTokens: 50,
                    totalTokens: 150,
                    reportedCostUsd: 0.125,
                    costSource: "provider_reported",
                    teamCredentialResourceId: resource.id,
                    teamCredentialActorAccountId: member.id,
                    credentialDeliveryMode: "brokered",
                },
            });
        }
        await db.usageEventTeamCredentialGroupAttribution.createMany({
            data: admissionEventIds.map((usageEventId) => ({ usageEventId, teamGroupId: group.id })),
        });

        const allLimitRows = parseUsageLimitRows(await db.teamCredentialUsageLimit.findMany({
            where: { resourceId: resource.id },
            select: TEAM_CREDENTIAL_USAGE_LIMIT_SELECT,
            orderBy: { createdAt: "asc" },
        }));
        const enabledLimitRows = allLimitRows.filter((limit) => limit.enabled);

        // Canonical DB baselines (without custodianAccountId -> always evaluates directly from UsageEvent).
        const dbBaselineAll = await inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
            resourceId: resource.id,
            actorAccountId: member.id,
            limits: allLimitRows,
            now,
        }));
        const dbBaselineEnabled = await inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
            resourceId: resource.id,
            actorAccountId: member.id,
            limits: enabledLimitRows,
            now,
        }));
        expect(dbBaselineEnabled).toMatchObject({
            ok: true,
            applied: [
                { limitId: resourceTokensLimit.id, metric: "total_tokens", recorded: 1500, maximum: 100000 },
                { limitId: eachMemberReqLimit.id, metric: "inference_requests", recorded: 10, maximum: 100 },
                { limitId: teamMemberCostLimit.id, metric: "cost_usd", recorded: 1.25, maximum: 50 },
                { limitId: groupTokensLimit.id, metric: "total_tokens", recorded: 1500, maximum: 100000 },
            ],
        });

        // 1. Uninitialized period fallback: when no teamSpend counters exist yet, MUST fall back to DB and never return 0!
        const uninitialized = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
                resourceId: resource.id,
                custodianAccountId: custodian.id,
                actorAccountId: member.id,
                limits: allLimitRows,
                now,
            })),
        );
        expect(uninitialized.result).toEqual(dbBaselineAll);
        expect(countTableVerb(uninitialized.summary!, "INSERT", "UsageAccountingProjection")).toBe(0);
        expect(countTableVerb(uninitialized.summary!, "UPDATE", "UsageAccountingProjection")).toBe(0);

        // 2. Initialize teamSpend counters for the 4 enabled limits via the canonical admission counter owner.
        const initEval = await inTx((tx) => evaluateTeamCredentialUsageCountersInTx(tx, {
            resourceId: resource.id,
            custodianAccountId: custodian.id,
            actorAccountId: member.id,
            limits: enabledLimitRows,
            currentGroupIds: [group.id],
            now,
        }));
        expect(initEval).toEqual(dbBaselineEnabled);
        expect(await db.usageAccountingProjection.count({
            where: { accountId: custodian.id, kind: "teamSpend" },
        })).toBe(4);

        // 3. Full counter hit inside inReadSnapshot: 0 UsageEvent / SessionTurn / GroupAttribution queries, exact parity!
        const hitTelemetry = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
                resourceId: resource.id,
                custodianAccountId: custodian.id,
                actorAccountId: member.id,
                limits: enabledLimitRows,
                now,
            })),
        );
        expect(hitTelemetry.result).toEqual(dbBaselineEnabled);
        expect(countTableVerb(hitTelemetry.summary!, "SELECT", "UsageAccountingProjection")).toBe(1);
        expect(countTableVerb(hitTelemetry.summary!, "SELECT", "UsageEvent")).toBe(0);
        expect(countTableVerb(hitTelemetry.summary!, "SELECT", "SessionTurn")).toBe(0);
        expect(countTableVerb(hitTelemetry.summary!, "SELECT", "UsageEventTeamCredentialGroupAttribution")).toBe(0);
        expect(countTableVerb(hitTelemetry.summary!, "INSERT", "UsageAccountingProjection")).toBe(0);
        expect(countTableVerb(hitTelemetry.summary!, "UPDATE", "UsageAccountingProjection")).toBe(0);

        // 4. Partial counter hit: 4 enabled limits hit counters, ONLY the 1 missing disabled resource limit falls back to DB!
        const partialTelemetry = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
                resourceId: resource.id,
                custodianAccountId: custodian.id,
                actorAccountId: member.id,
                limits: allLimitRows,
                now,
            })),
        );
        expect(partialTelemetry.result).toEqual(dbBaselineAll);
        expect(countTableVerb(partialTelemetry.summary!, "SELECT", "UsageAccountingProjection")).toBe(1);
        // The missing disabled limit is subjectKind='resource', so group attributions must NOT be queried!
        expect(countTableVerb(partialTelemetry.summary!, "SELECT", "UsageEventTeamCredentialGroupAttribution")).toBe(0);
        expect(countTableVerb(partialTelemetry.summary!, "INSERT", "UsageAccountingProjection")).toBe(0);
        expect(partialTelemetry.result.ok && partialTelemetry.result.applied.find((d) => d.limitId === disabledDayTokensLimit.id)?.recorded).toBe(1500);

        // 5. End-to-end queryTeamCredentialUsage reuses counters: 0 extra UsageEvent / SessionTurn / GroupAttribution scans for limits!
        const queryTelemetry = await captureSqlTelemetry(() =>
            queryTeamCredentialUsage(member.id, {
                resourceId: resource.id,
                startMs: observedAt.getTime(),
                endMs: observedAt.getTime(),
                granularity: "day",
                costMode: "auto",
            }, TEST_AUTHENTICATION),
        );
        if ("ok" in queryTelemetry.result) throw new Error(`Usage refused: ${queryTelemetry.result.error}`);
        expect(queryTelemetry.result.limits).toEqual(
            enabledLimitRows.map((limit, idx) => {
                const decision = dbBaselineEnabled.ok ? dbBaselineEnabled.applied[idx]! : undefined;
                if (!decision) throw new Error("Expected baseline decision");
                return {
                    id: limit.id,
                    subjectKind: limit.subjectKind,
                    subjectId: limit.subjectId,
                    period: limit.period,
                    metric: limit.metric,
                    maximum: limit.maximum,
                    enabled: limit.enabled,
                    currentWindow: {
                        recorded: String(decision.recorded),
                        resetsAtUtc: decision.resetsAt.toISOString(),
                    },
                };
            }),
        );
        expect(countTableVerb(queryTelemetry.summary!, "SELECT", "UsageAccountingProjection")).toBe(1);
        expect(countTableVerb(queryTelemetry.summary!, "SELECT", "SessionTurn")).toBe(0);
        expect(countTableVerb(queryTelemetry.summary!, "SELECT", "UsageEventTeamCredentialGroupAttribution")).toBe(0);
        // Only the 2 usage-history reads (sessionless range + session history), 0 extra limit-evaluation UsageEvent scans!
        expect(countTableVerb(queryTelemetry.summary!, "SELECT", "UsageEvent")).toBe(2);

        // 6. End-to-end listTeamCredentialUsageLimitsInTx also reuses counters inside inReadSnapshot!
        const listTelemetry = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => listTeamCredentialUsageLimitsInTx(tx, {
                actorAccountId: member.id,
                resourceId: resource.id,
                authentication: TEST_AUTHENTICATION,
            })),
        );
        expect(listTelemetry.result.ok).toBe(true);
        expect(countTableVerb(listTelemetry.summary!, "SELECT", "UsageAccountingProjection")).toBe(1);
        expect(countTableVerb(listTelemetry.summary!, "SELECT", "UsageEvent")).toBe(0);
        expect(countTableVerb(listTelemetry.summary!, "SELECT", "SessionTurn")).toBe(0);
        expect(countTableVerb(listTelemetry.summary!, "SELECT", "UsageEventTeamCredentialGroupAttribution")).toBe(0);
    });

    it("preserves cost_limit_unavailable parity when a teamSpend counter records unavailable cost measurement", async () => {
        const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const member = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "W17 Cost Unavailable Team" } });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: storedPlainPrivateLabel("W17 Cost Unavailable Resource"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "team_context_required",
                allMembersDeliveryMode: "brokered",
                sourceBindingJson: sourceBinding("conn-w17-unavail"),
            },
        });
        const now = new Date();
        const dayBounds = resolveUsageBucketBounds("day", now.getTime(), 0);
        const createdAt = new Date(dayBounds.bucketStartMs);
        const observedAt = new Date(Math.max(dayBounds.bucketStartMs, now.getTime() - 1_000));

        const costLimit = await db.teamCredentialUsageLimit.create({
            data: {
                resourceId: resource.id,
                subjectKind: "resource",
                subjectId: "",
                period: "day",
                metric: "cost_usd",
                maximum: "10",
                enabled: true,
                createdAt,
            },
        });
        await db.usageEvent.create({
            data: {
                accountId: member.id,
                observedAt,
                agentId: "codex",
                scope: "turn_delta",
                source: "runtime",
                totalTokens: 500,
                costSource: "none",
                teamCredentialResourceId: resource.id,
                teamCredentialActorAccountId: member.id,
                credentialDeliveryMode: "brokered",
            },
        });

        const parsedLimits = parseUsageLimitRows([costLimit]);
        const dbBaseline = await inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
            resourceId: resource.id,
            actorAccountId: member.id,
            limits: parsedLimits,
            now,
        }));
        expect(dbBaseline).toEqual({
            ok: false,
            unavailable: { limitId: costLimit.id, metric: "cost_usd", reason: "cost_limit_unavailable" },
        });

        // Initialize counter -> records measurementUnavailable: true.
        await inTx((tx) => evaluateTeamCredentialUsageCountersInTx(tx, {
            resourceId: resource.id,
            custodianAccountId: custodian.id,
            actorAccountId: member.id,
            limits: parsedLimits,
            currentGroupIds: [],
            now,
        }));

        const counterProjection = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
                resourceId: resource.id,
                custodianAccountId: custodian.id,
                actorAccountId: member.id,
                limits: parsedLimits,
                now,
            })),
        );
        expect(counterProjection.result).toEqual(dbBaseline);
        expect(countTableVerb(counterProjection.summary!, "SELECT", "UsageAccountingProjection")).toBe(1);
        expect(countTableVerb(counterProjection.summary!, "SELECT", "UsageEvent")).toBe(0);
    });

    it("skips Session access queries for sessionless external-API-key usage and narrows multi-resource session lookups while preserving redaction", async () => {
        const manager = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "W17 Session Breakdown Team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: "owner", status: "active" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: other.id, role: "member", status: "active" } });

        const extResource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: manager.id,
                displayName: storedPlainPrivateLabel("W17 External API Resource"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                allMembersDeliveryMode: "brokered",
                sourceBindingJson: sourceBinding("conn-w17-ext"),
            },
        });
        const observedAt = new Date();
        await db.usageEvent.createMany({
            data: Array.from({ length: 10 }, (_, i) => ({
                id: `w17-ext-${i}-${randomUUID()}`,
                accountId: other.id,
                sessionId: null,
                observedAt,
                agentId: "external",
                scope: "turn_delta",
                source: "team_credential_external_terminal",
                totalTokens: 25,
                requestCount: 1,
                teamCredentialResourceId: extResource.id,
                teamCredentialActorAccountId: other.id,
                teamCredentialExternalApiKeyId: "ext-key-1",
                credentialDeliveryMode: "external_api",
            })),
        });

        // 1. Sessionless external-API-key traffic with breakdown: 'session' -> 0 Session queries!
        const sessionlessTelemetry = await captureSqlTelemetry(() =>
            queryTeamCredentialUsage(manager.id, {
                resourceId: extResource.id,
                startMs: observedAt.getTime(),
                endMs: observedAt.getTime(),
                granularity: "day",
                costMode: "auto",
                breakdown: "session",
            }, TEST_AUTHENTICATION),
        );
        if ("ok" in sessionlessTelemetry.result) throw new Error(`Usage refused: ${sessionlessTelemetry.result.error}`);
        expect(sessionlessTelemetry.result.totals.tokens.total).toBe(250);
        expect(sessionlessTelemetry.result.breakdown).toEqual([
            expect.objectContaining({ key: "unavailable_session", label: "Unavailable session" }),
        ]);
        expect(countTableVerb(sessionlessTelemetry.summary!, "SELECT", "Session")).toBe(0);

        // 2. Sessionless external-API-key traffic for non-manager with breakdown: 'worker_machine' -> 0 Session queries!
        const workerMachineTelemetry = await captureSqlTelemetry(() =>
            queryTeamCredentialUsage(other.id, {
                resourceId: extResource.id,
                startMs: observedAt.getTime(),
                endMs: observedAt.getTime(),
                granularity: "day",
                costMode: "auto",
                breakdown: "worker_machine",
            }, TEST_AUTHENTICATION),
        );
        if ("ok" in workerMachineTelemetry.result) throw new Error(`Usage refused: ${workerMachineTelemetry.result.error}`);
        expect(workerMachineTelemetry.result.breakdown).toEqual([
            expect.objectContaining({ key: "unavailable_worker_machine", label: "Unavailable machine" }),
        ]);
        expect(countTableVerb(workerMachineTelemetry.summary!, "SELECT", "Session")).toBe(0);

        // 3. Session-bound authorization parity: owned + complete-share visible; unshared + incomplete-publication redacted!
        const sessionResource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: manager.id,
                displayName: storedPlainPrivateLabel("W17 Session Auth Resource"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "team_context_required",
                allMembersDeliveryMode: "brokered",
                sourceBindingJson: sourceBinding("conn-w17-sess"),
            },
        });
        const ownedSession = await db.session.create({
            data: { accountId: manager.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" },
        });
        const sharedCompleteSession = await db.session.create({
            data: {
                accountId: other.id,
                tag: randomUUID(),
                metadata: "{}",
                encryptionMode: "plain",
                currentStorageState: "snapshot_complete",
                seq: 1,
                materializationPublicationId: "pub-complete-w17",
                materializedThroughSourceAt: BigInt(observedAt.getTime()),
                publishedThroughServerSeq: 1,
            },
        });
        const sharedIncompleteSession = await db.session.create({
            data: {
                accountId: other.id,
                tag: randomUUID(),
                metadata: "{}",
                encryptionMode: "plain",
                currentStorageState: "snapshot_complete",
                seq: 1,
                materializationPublicationId: "   ",
                materializedThroughSourceAt: BigInt(observedAt.getTime()),
                publishedThroughServerSeq: 1,
            },
        });
        const unsharedSession = await db.session.create({
            data: { accountId: other.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" },
        });
        await db.sessionGrant.createMany({
            data: [
                {
                    principalKind: "account",
                    sessionId: sharedCompleteSession.id,
                    createdByAccountId: other.id,
                    accountId: manager.id,
                    accessLevel: "view",
                },
                {
                    principalKind: "account",
                    sessionId: sharedIncompleteSession.id,
                    createdByAccountId: other.id,
                    accountId: manager.id,
                    accessLevel: "view",
                },
            ],
        });
        await db.usageEvent.createMany({
            data: [ownedSession, sharedCompleteSession, sharedIncompleteSession, unsharedSession].map((sess, idx) => ({
                id: `w17-s-ev-${idx}-${randomUUID()}`,
                accountId: manager.id,
                sessionId: sess.id,
                observedAt,
                agentId: "codex",
                scope: "turn_delta",
                source: "codex_app_server",
                totalTokens: 100,
                teamCredentialResourceId: sessionResource.id,
                teamCredentialActorAccountId: manager.id,
                credentialDeliveryMode: "brokered",
            })),
        });

        const authTelemetry = await captureSqlTelemetry(() =>
            queryTeamCredentialUsage(manager.id, {
                resourceId: sessionResource.id,
                startMs: observedAt.getTime(),
                endMs: observedAt.getTime(),
                granularity: "day",
                costMode: "auto",
                breakdown: "session",
            }, TEST_AUTHENTICATION),
        );
        if ("ok" in authTelemetry.result) throw new Error(`Usage refused: ${authTelemetry.result.error}`);
        expect(authTelemetry.result.totals.tokens.total).toBe(400);
        expect(authTelemetry.result.breakdown?.map((entry) => entry.key).sort()).toEqual(
            ["unavailable_session", ownedSession.id, sharedCompleteSession.id].sort(),
        );
        const unavailableEntry = authTelemetry.result.breakdown?.find((entry) => entry.key === "unavailable_session");
        expect(unavailableEntry?.totals.tokens.total).toBe(200);
        expect(countTableVerb(authTelemetry.summary!, "SELECT", "Session")).toBe(1);

        // 4. Multi-resource Team aggregate (>200 resources where only 1 has session usage): narrows Session lookup to 1 chunk!
        await db.teamCredentialResource.createMany({
            data: Array.from({ length: 205 }, (_, i) => ({
                id: `w17-idle-res-${i}-${randomUUID()}`,
                teamId: team.id,
                custodianAccountId: manager.id,
                displayName: storedPlainPrivateLabel(`W17 Idle Resource ${i}`),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "team_context_required",
                allMembersDeliveryMode: "brokered",
                sourceBindingJson: sourceBinding(`conn-w17-idle-${i}`),
            })),
        });
        const teamAggregateTelemetry = await captureSqlTelemetry(() =>
            queryTeamCredentialUsage(manager.id, {
                subject: { kind: "team", teamId: team.id },
                startMs: observedAt.getTime(),
                endMs: observedAt.getTime(),
                granularity: "day",
                costMode: "auto",
                breakdown: "session",
            }, TEST_AUTHENTICATION),
        );
        if ("ok" in teamAggregateTelemetry.result) throw new Error(`Usage refused: ${teamAggregateTelemetry.result.error}`);
        expect(teamAggregateTelemetry.result.breakdown?.map((entry) => entry.key).sort()).toEqual(
            ["unavailable_session", ownedSession.id, sharedCompleteSession.id].sort(),
        );
        expect(countTableVerb(teamAggregateTelemetry.summary!, "SELECT", "Session")).toBe(1);
    });

    it("enforces identical limit refusal on counter and scan paths immediately after same-transaction usage writes and in the next transaction", async () => {
        const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const member = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "W17 Enforcement Parity Team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "owner", status: "active" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member", status: "active" } });

        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: storedPlainPrivateLabel("W17 Enforcement Resource"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "team_context_required",
                allMembersDeliveryMode: "brokered",
                sourceBindingJson: sourceBinding("conn-w17-enforce"),
            },
        });

        const now = new Date("2026-09-07T12:00:00Z");
        const dayBounds = resolveUsageBucketBounds("day", now.getTime(), 0);
        const monthBounds = resolveUsageBucketBounds("month", now.getTime(), 0);
        const dayResetsAt = new Date(dayBounds.bucketEndMs);
        const monthResetsAt = new Date(monthBounds.bucketEndMs);

        const tokenLimit = await db.teamCredentialUsageLimit.create({
            data: {
                resourceId: resource.id,
                subjectKind: "resource",
                subjectId: "",
                period: "day",
                metric: "total_tokens",
                maximum: "1000",
                enabled: true,
                createdAt: new Date("2026-09-01T00:00:00Z"),
            },
        });
        const requestLimit = await db.teamCredentialUsageLimit.create({
            data: {
                resourceId: resource.id,
                subjectKind: "each_member",
                subjectId: "",
                period: "month",
                metric: "inference_requests",
                maximum: "2",
                enabled: true,
                createdAt: new Date("2026-09-01T00:00:01Z"),
            },
        });

        const externalRequestId = `w17-ext-req-${randomUUID()}`;
        const externalAdmission = await db.usageEvent.create({
            data: {
                accountId: member.id,
                observedAt: now,
                externalKey: externalRequestId,
                agentId: "team_credential_broker",
                source: TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
                scope: "turn_delta",
                requestCount: 1,
                teamCredentialResourceId: resource.id,
                teamCredentialActorAccountId: member.id,
                teamCredentialExternalApiKeyId: "ext-key-w17-enforce",
                brokerMachineId: "broker-w17",
                credentialDeliveryMode: "external_api",
            },
        });
        await db.usageEvent.create({
            data: {
                accountId: member.id,
                observedAt: now,
                agentId: "codex",
                source: "runtime",
                scope: "turn_delta",
                isCumulative: false,
                inputTokens: 300,
                outputTokens: 100,
                totalTokens: 400,
                teamCredentialResourceId: resource.id,
                teamCredentialActorAccountId: member.id,
                credentialDeliveryMode: "brokered",
            },
        });

        const limits = parseUsageLimitRows([tokenLimit, requestLimit]);

        // Initialize teamSpend counters via the canonical admission evaluator while spend is below both limits.
        const initialAdmission = await inTx((tx) => evaluateTeamCredentialUsageAdmissionLimitsInTx(tx, {
            resourceId: resource.id,
            actorAccountId: member.id,
            now,
        }));
        expect(initialAdmission).toEqual({
            ok: true,
            applied: [
                { limitId: tokenLimit.id, metric: "total_tokens", recorded: 400, maximum: 1000, resetsAt: dayResetsAt },
                { limitId: requestLimit.id, metric: "inference_requests", recorded: 1, maximum: 2, resetsAt: monthResetsAt },
            ],
            budgetGroupIds: [],
        });

        // 1. Below limit: both counter path (0 UsageEvent queries) and DB scan path allow (`denied === null`).
        const belowCounter = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
                resourceId: resource.id,
                custodianAccountId: custodian.id,
                actorAccountId: member.id,
                limits,
                now,
            })),
        );
        const belowScan = await inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
            resourceId: resource.id,
            actorAccountId: member.id,
            limits,
            now,
        }));
        expect(belowScan.ok).toBe(true);
        expect("denied" in belowScan ? belowScan.denied : null).toBeNull();
        expect(belowCounter.result).toEqual(belowScan);
        expect("denied" in belowCounter.result ? belowCounter.result.denied : null).toBeNull();
        expect(countTableVerb(belowCounter.summary!, "SELECT", "UsageAccountingProjection")).toBe(1);
        expect(countTableVerb(belowCounter.summary!, "SELECT", "UsageEvent")).toBe(0);

        const expectedTokenDenial = {
            ok: false,
            denied: {
                limitId: tokenLimit.id,
                metric: "total_tokens",
                recorded: 1100,
                maximum: 1000,
                resetsAt: dayResetsAt,
            },
            applied: [
                { limitId: tokenLimit.id, metric: "total_tokens", recorded: 1100, maximum: 1000, resetsAt: dayResetsAt },
                { limitId: requestLimit.id, metric: "inference_requests", recorded: 1, maximum: 2, resetsAt: monthResetsAt },
            ],
        };

        // 2. Write terminal token usage pushing spend over the limit via the real usageWriteService
        //    in-tx helper (which calls refreshTeamCredentialUsageCountersInTx in the SAME tx), then
        //    check BOTH counter and DB scan paths immediately inside that SAME transaction.
        await inTx(async (tx) => {
            const written = await recordTeamCredentialExternalTerminalUsageEventInTx(tx, {
                accountId: member.id,
                requestId: externalRequestId,
                completedAt: now,
                outcome: "succeeded",
                measurement: "reported",
                modelId: "codex",
                tokens: { input: 500, output: 200, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 700 },
                cost: null,
                authority: {
                    kind: "teamCredentialExternalTerminal",
                    admissionUsageEventId: externalAdmission.id,
                    requestingAccountId: member.id,
                    resourceId: resource.id,
                    brokerMachineId: "broker-w17",
                },
            });
            expect(written).toMatchObject({ created: true });

            const sameTxCounter = await captureSqlTelemetry(() =>
                projectTeamCredentialUsageLimitsInTx(tx, {
                    resourceId: resource.id,
                    custodianAccountId: custodian.id,
                    actorAccountId: member.id,
                    limits,
                    now,
                }),
            );
            const sameTxScan = await projectTeamCredentialUsageLimitsInTx(tx, {
                resourceId: resource.id,
                actorAccountId: member.id,
                limits,
                now,
            });
            expect(sameTxScan).toEqual(expectedTokenDenial);
            expect(sameTxCounter.result).toEqual(sameTxScan);
            expect(countTableVerb(sameTxCounter.summary!, "SELECT", "UsageAccountingProjection")).toBe(1);
            expect(countTableVerb(sameTxCounter.summary!, "SELECT", "UsageEvent")).toBe(0);
            expect(countTableVerb(sameTxCounter.summary!, "SELECT", "SessionTurn")).toBe(0);
            expect(countTableVerb(sameTxCounter.summary!, "SELECT", "UsageEventTeamCredentialGroupAttribution")).toBe(0);
        });

        // 3. Straight after in the NEXT transaction: counter path, DB scan path, and admission evaluator all refuse identically.
        const nextTxTokenCounter = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
                resourceId: resource.id,
                custodianAccountId: custodian.id,
                actorAccountId: member.id,
                limits,
                now,
            })),
        );
        const nextTxTokenScan = await inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
            resourceId: resource.id,
            actorAccountId: member.id,
            limits,
            now,
        }));
        const nextTxTokenAdmission = await captureSqlTelemetry(() =>
            inTx((tx) => evaluateTeamCredentialUsageAdmissionLimitsInTx(tx, {
                resourceId: resource.id,
                actorAccountId: member.id,
                now,
            })),
        );
        expect(nextTxTokenScan).toEqual(expectedTokenDenial);
        expect(nextTxTokenCounter.result).toEqual(nextTxTokenScan);
        expect(countTableVerb(nextTxTokenCounter.summary!, "SELECT", "UsageAccountingProjection")).toBe(1);
        expect(countTableVerb(nextTxTokenCounter.summary!, "SELECT", "UsageEvent")).toBe(0);
        expect(nextTxTokenAdmission.result).toEqual({ ...nextTxTokenScan, budgetGroupIds: [] });
        expect(countTableVerb(nextTxTokenAdmission.summary!, "SELECT", "UsageAccountingProjection")).toBe(1);
        expect(countTableVerb(nextTxTokenAdmission.summary!, "SELECT", "UsageEvent")).toBe(0);

        const expectedRequestDenial = {
            ok: false,
            denied: {
                limitId: requestLimit.id,
                metric: "inference_requests",
                recorded: 2,
                maximum: 2,
                resetsAt: monthResetsAt,
            },
            applied: [
                { limitId: tokenLimit.id, metric: "total_tokens", recorded: 1100, maximum: 1000, resetsAt: dayResetsAt },
                { limitId: requestLimit.id, metric: "inference_requests", recorded: 2, maximum: 2, resetsAt: monthResetsAt },
            ],
        };

        // 4. Write an admission request pushing inference_requests to the monthly limit via the real
        //    usageWriteService admission helper (which calls recordTeamCredentialAdmissionCountersInTx
        //    in-place in the SAME tx), and verify identical refusal in the SAME and NEXT transactions.
        await inTx(async (tx) => {
            const admissionWrite = await recordTeamCredentialAdmissionUsageEventInTx(tx, {
                accountId: member.id,
                sessionId: null,
                turnId: null,
                observedAt: now,
                externalKey: `w17-adm-2-${randomUUID()}`,
                modelId: "codex",
                authority: {
                    kind: "teamCredentialAdmission",
                    requestingAccountId: member.id,
                    resourceId: resource.id,
                    externalApiKeyId: null,
                    sourceCredentialId: null,
                    workerMachineId: null,
                    brokerMachineId: "broker-w17",
                    deliveryMode: "brokered",
                    executionRunId: null,
                    groupIds: [],
                },
            });
            expect(admissionWrite).toMatchObject({ created: true });

            const sameTxCounter = await captureSqlTelemetry(() =>
                projectTeamCredentialUsageLimitsInTx(tx, {
                    resourceId: resource.id,
                    custodianAccountId: custodian.id,
                    actorAccountId: member.id,
                    limits,
                    now,
                }),
            );
            const sameTxScan = await projectTeamCredentialUsageLimitsInTx(tx, {
                resourceId: resource.id,
                actorAccountId: member.id,
                limits,
                now,
            });
            expect(sameTxScan).toEqual(expectedRequestDenial);
            expect(sameTxCounter.result).toEqual(sameTxScan);
            expect(countTableVerb(sameTxCounter.summary!, "SELECT", "UsageAccountingProjection")).toBe(1);
            expect(countTableVerb(sameTxCounter.summary!, "SELECT", "UsageEvent")).toBe(0);
        });

        const nextTxRequestCounter = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
                resourceId: resource.id,
                custodianAccountId: custodian.id,
                actorAccountId: member.id,
                limits,
                now,
            })),
        );
        const nextTxRequestScan = await inReadSnapshot((tx) => projectTeamCredentialUsageLimitsInTx(tx, {
            resourceId: resource.id,
            actorAccountId: member.id,
            limits,
            now,
        }));
        const nextTxRequestAdmission = await captureSqlTelemetry(() =>
            inTx((tx) => evaluateTeamCredentialUsageAdmissionLimitsInTx(tx, {
                resourceId: resource.id,
                actorAccountId: member.id,
                now,
            })),
        );
        expect(nextTxRequestScan).toEqual(expectedRequestDenial);
        expect(nextTxRequestCounter.result).toEqual(nextTxRequestScan);
        expect(countTableVerb(nextTxRequestCounter.summary!, "SELECT", "UsageAccountingProjection")).toBe(1);
        expect(countTableVerb(nextTxRequestCounter.summary!, "SELECT", "UsageEvent")).toBe(0);
        expect(nextTxRequestAdmission.result).toEqual({ ...nextTxRequestScan, budgetGroupIds: [] });
        expect(countTableVerb(nextTxRequestAdmission.summary!, "SELECT", "UsageAccountingProjection")).toBe(1);
        expect(countTableVerb(nextTxRequestAdmission.summary!, "SELECT", "UsageEvent")).toBe(0);
    });
});

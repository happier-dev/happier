import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { serializeAutomationRunExecutionRecipeV1 } from "@happier-dev/protocol/automations/automationRunExecutionRecipeV1";
import { deriveSessionCreationTagV1 } from "@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1";
import { buildPluginDomainAccountChangeEntityId } from "@happier-dev/protocol/changes/pluginDomain";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { releaseErasedAccountCloudGrowthUsageInTx } from "./automationCloudGrowthUsage";
import { getWorkflowPublicationAudienceInTx } from "@/app/workflows/workflowPublicationAudience";
import { markPluginWebhookRoutesAccountsChangedInTxV1 } from "@/app/plugins/webhooks/accountChange";
import {
    SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
    sweepSep3415WebhookSubscriptionRenewalsV1,
} from "@/app/plugins/webhooks/sep3415WebhookIngress";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function buildRecipeEnvelope(target: { kind: "existingSession"; sessionId: string } | { kind: "newSession" }): string {
    const serialized = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        template: { t: "plain", v: { v: 1, prompt: "hi" } },
        triggerEvidence: null,
        target: target.kind === "existingSession"
            ? { kind: "existingSession", sessionId: target.sessionId }
            : {
                kind: "newSession",
                spawn: {
                    executionTarget: { serverId: "server-w87", machineId: "machine-w87" },
                    directory: { kind: "path", path: "/tmp/w87" },
                    agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
                },
            },
        assignmentMachineIds: [],
    });
    if (serialized.kind !== "available") {
        throw new Error("Invalid recipe fixture");
    }
    return serialized.serialized;
}


describe("W87 Pass #5 — Server Channels/Webhooks, Automations & Workflows cost contracts (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w87-p5-server-",
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        harness?.resetEnv();
        await harness?.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.hostedUsageBucket.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("W1: releaseErasedAccountCloudGrowthUsageInTx batches active cloud growth settlements instead of 3N+1 SQL", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-w87-w1-${randomUUID()}` },
            select: { id: true },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "w87-cloud-growth",
                                targetType: "new_session",
                templateCiphertext: JSON.stringify({ t: "plain", v: { prompt: "x" } }),
            },
            select: { id: true },
        });
        const period = "2026-12";
        await db.hostedUsageBucket.createMany({
            data: [
                {
                    ownerKind: "account",
                    ownerId: account.id,
                    period,
                    metric: "growth_gsc_syncs",
                    reserved: 8,
                    settled: 0,
                },
                {
                    ownerKind: "account",
                    ownerId: account.id,
                    period,
                    metric: "growth_crawl_pages",
                    reserved: 40,
                    settled: 0,
                },
            ],
        });

        const trigger = await db.automationTrigger.create({
            data: {
                automationId: automation.id,
                kind: "schedule",
                enabled: true,
                revision: 1,
                scheduleKind: "interval",
                everyMs: 60_000,
            },
            select: { id: true },
        });
        const now = new Date("2026-12-11T08:00:00.000Z");
        const gscRunIds: string[] = [];
        const crawlRunIds: string[] = [];
        const terminalRunIds: string[] = [];

        for (let i = 0; i < 8; i += 1) {
            const run = await db.automationRun.create({
                data: {
                    accountId: account.id, linkedAccountId: account.id,
                    automationId: automation.id,
                    originKind: "automation",
                    triggerId: trigger.id,
                    causeKind: "trigger",
                    causeTriggerKind: "schedule",
                    causeTriggerRevision: 1,
                    causeOccurredAt: now,
                    causeScheduledFor: now,
                    occurrenceKey: createHash("sha256").update(`w87-occ-1-${randomUUID()}`).digest("base64url"),
                    state: i % 3 === 0 ? "queued" : i % 3 === 1 ? "claimed" : "running",
                    scheduledAt: now,
                    dueAt: now,
                    cloudJobKind: "gsc_sync",
                    cloudGrowthUsageReservation: { ownerKind: "account", ownerId: account.id, period },
                },
                select: { id: true },
            });
            gscRunIds.push(run.id);
        }
        for (let i = 0; i < 4; i += 1) {
            const run = await db.automationRun.create({
                data: {
                    accountId: account.id, linkedAccountId: account.id,
                    automationId: automation.id,
                    originKind: "automation",
                    triggerId: trigger.id,
                    causeKind: "trigger",
                    causeTriggerKind: "schedule",
                    causeTriggerRevision: 1,
                    causeOccurredAt: now,
                    causeScheduledFor: now,
                    occurrenceKey: createHash("sha256").update(`w87-occ-2-${randomUUID()}`).digest("base64url"),
                    state: "running",
                    scheduledAt: now,
                    dueAt: now,
                    cloudJobKind: "seo_crawl",
                    cloudGrowthUsageReservation: {
                        ownerKind: "account",
                        ownerId: account.id,
                        period,
                        reservedPages: 10,
                        usedPages: i + 1,
                    },
                },
                select: { id: true },
            });
            crawlRunIds.push(run.id);
        }
        for (let i = 0; i < 2; i += 1) {
            const run = await db.automationRun.create({
                data: {
                    accountId: account.id, linkedAccountId: account.id,
                    automationId: automation.id,
                    originKind: "automation",
                    triggerId: trigger.id,
                    causeKind: "trigger",
                    causeTriggerKind: "schedule",
                    causeTriggerRevision: 1,
                    causeOccurredAt: now,
                    causeScheduledFor: now,
                    occurrenceKey: createHash("sha256").update(`w87-occ-3-${randomUUID()}`).digest("base64url"),
                    state: "succeeded",
                    scheduledAt: now,
                    dueAt: now,
                    cloudJobKind: "seo_crawl",
                    cloudGrowthUsageReservation: {
                        ownerKind: "account",
                        ownerId: account.id,
                        period,
                        reservedPages: 10,
                        usedPages: 5,
                    },
                },
                select: { id: true },
            });
            terminalRunIds.push(run.id);
        }

        const { summary: telemetry } = await captureSqlTelemetry(async () => {
            await inTx(async (tx) => {
                await releaseErasedAccountCloudGrowthUsageInTx(tx, account.id);
            });
        });

        const runSelects = (telemetry?.sqlFingerprints ?? []).filter(
            (f) => f.table === "AutomationRun" && f.verb.toUpperCase() === "SELECT",
        ).reduce((sum, f) => sum + f.count, 0);
        const totalSql = (telemetry?.sqlCount ?? -1);

        // Cost contract: 1 SELECT on AutomationRun, <= 12 total SQL (was 13 SELECTs and ~49+ SQL).
        expect(runSelects).toBe(1);
        expect(totalSql).toBeLessThanOrEqual(12);

        // Behavioral parity: buckets settled with exact reserved/settled deltas.
        const gscBucket = await db.hostedUsageBucket.findUniqueOrThrow({
            where: {
                ownerKind_ownerId_period_metric: {
                    ownerKind: "account",
                    ownerId: account.id,
                    period,
                    metric: "growth_gsc_syncs",
                },
            },
        });
        expect(gscBucket.reserved).toBe(0);
        expect(gscBucket.settled).toBe(0);

        const crawlBucket = await db.hostedUsageBucket.findUniqueOrThrow({
            where: {
                ownerKind_ownerId_period_metric: {
                    ownerKind: "account",
                    ownerId: account.id,
                    period,
                    metric: "growth_crawl_pages",
                },
            },
        });
        expect(crawlBucket.reserved).toBe(0);
        expect(crawlBucket.settled).toBe(1 + 2 + 3 + 4);

        // Non-crawl active runs had cloudGrowthUsageReservation cleared; crawl active runs kept receipt + got progress events.
        const gscAfter = await db.automationRun.findMany({
            where: { id: { in: gscRunIds } },
            select: { id: true, cloudGrowthUsageReservation: true },
        });
        expect(gscAfter.every((r) => r.cloudGrowthUsageReservation === null)).toBe(true);

        const crawlAfter = await db.automationRun.findMany({
            where: { id: { in: crawlRunIds } },
            select: { id: true, cloudGrowthUsageReservation: true },
        });
        expect(crawlAfter.every((r) => r.cloudGrowthUsageReservation !== null)).toBe(true);

        const events = await db.automationRunEvent.findMany({
            where: { runId: { in: crawlRunIds }, type: "seo_crawl_progress" },
            select: { runId: true, payload: true },
        });
        expect(events).toHaveLength(4);
        const pagesByRunId = new Map(events.map((e) => [e.runId, (e.payload as { pagesVisited: number }).pagesVisited]));
        for (let i = 0; i < 4; i += 1) {
            expect(pagesByRunId.get(crawlRunIds[i]!)).toBe(i + 1);
        }

        // Terminal runs were untouched (no extra progress events created).
        const terminalEvents = await db.automationRunEvent.findMany({
            where: { runId: { in: terminalRunIds } },
        });
        expect(terminalEvents).toHaveLength(0);
    });

    it("W2: getWorkflowPublicationAudienceInTx batches legacy pending-input Session lookups instead of N+1 SELECTs", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-w87-w2-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "w87-legacy-audience",
                                targetType: "existing_session",
                templateCiphertext: JSON.stringify({ t: "plain", v: { prompt: "x" } }),
            },
            select: { id: true },
        });

        const trigger = await db.automationTrigger.create({
            data: {
                automationId: automation.id,
                kind: "schedule",
                enabled: true,
                revision: 1,
                scheduleKind: "interval",
                everyMs: 60_000,
            },
            select: { id: true },
        });
        const now = new Date("2026-12-11T08:00:00.000Z");
        const runIds: string[] = [];
        const expectedSessionIds: string[] = [];

        // 6 existingSession legacy runs
        for (let i = 0; i < 6; i += 1) {
            const session = await db.session.create({
                data: {
                    accountId: account.id,
                    tag: `w87-existing-${i}-${randomUUID()}`,
                    metadata: "{}",
                },
                select: { id: true },
            });
            expectedSessionIds.push(session.id);
            const run = await db.automationRun.create({
                data: {
                    accountId: account.id, linkedAccountId: account.id,
                    automationId: automation.id,
                    originKind: "automation",
                    triggerId: trigger.id,
                    causeKind: "trigger",
                    causeTriggerKind: "schedule",
                    causeTriggerRevision: 1,
                    causeOccurredAt: now,
                    causeScheduledFor: now,
                    occurrenceKey: createHash("sha256").update(`w87-occ-4-${randomUUID()}`).digest("base64url"),
                    state: "running",
                    scheduledAt: now,
                    dueAt: now,
                    executionInputEnvelope: buildRecipeEnvelope({ kind: "existingSession", sessionId: session.id }),
                },
                select: { id: true },
            });
            runIds.push(run.id);
        }

        // 6 newSession legacy runs (matched by deterministic creation tag)
        for (let i = 0; i < 6; i += 1) {
            const run = await db.automationRun.create({
                data: {
                    accountId: account.id, linkedAccountId: account.id,
                    automationId: automation.id,
                    originKind: "automation",
                    triggerId: trigger.id,
                    causeKind: "trigger",
                    causeTriggerKind: "schedule",
                    causeTriggerRevision: 1,
                    causeOccurredAt: now,
                    causeScheduledFor: now,
                    occurrenceKey: createHash("sha256").update(`w87-occ-5-${randomUUID()}`).digest("base64url"),
                    state: "running",
                    scheduledAt: now,
                    dueAt: now,
                    executionInputEnvelope: buildRecipeEnvelope({ kind: "newSession" }),
                },
                select: { id: true },
            });
            runIds.push(run.id);
            const tag = deriveSessionCreationTagV1({
                callerCreationNamespace: `automation:${automation.id}`,
                creationKey: `automation-run:${run.id}`,
            });
            const session = await db.session.create({
                data: {
                    accountId: account.id,
                    tag,
                    metadata: "{}",
                },
                select: { id: true },
            });
            expectedSessionIds.push(session.id);
        }

        // 2 negative cases: missing existingSession & unparsed/non-matching envelope
        const missingRun = await db.automationRun.create({
            data: {
                accountId: account.id, linkedAccountId: account.id,
                automationId: automation.id,
                originKind: "automation",
                    triggerId: trigger.id,
                    causeKind: "trigger",
                    causeTriggerKind: "schedule",
                    causeTriggerRevision: 1,
                    causeOccurredAt: now,
                    causeScheduledFor: now,
                    occurrenceKey: createHash("sha256").update(`w87-occ-6-${randomUUID()}`).digest("base64url"),
                state: "running",
                scheduledAt: now,
                    dueAt: now,
                executionInputEnvelope: buildRecipeEnvelope({ kind: "existingSession", sessionId: "non-existent-session-id" }),
            },
            select: { id: true },
        });
        runIds.push(missingRun.id);

        const { result: audience, summary: telemetry } = await captureSqlTelemetry(async () =>
            inTx(async (tx) =>
                getWorkflowPublicationAudienceInTx(tx, {
                    accountId: account.id,
                    runIds,
                    includeWatchers: false,
                    includeFollowDestinations: false,
                    includeManagedWakes: false,
                    includeWorkflowRunRecipients: false,
                    includeLegacyPendingInputSessions: true,
                }),
            ),
        );

        const sessionSelects = (telemetry?.sqlFingerprints ?? []).filter(
            (f) => f.table === "Session" && f.verb.toUpperCase() === "SELECT",
        ).reduce((sum, f) => sum + f.count, 0);

        // Cost contract: <= 2 batched Session SELECTs (1 for ids + 1 for tags), was 13 serial SELECTs.
        expect(sessionSelects).toBeGreaterThanOrEqual(1);
        expect(sessionSelects).toBeLessThanOrEqual(2);
        expect(telemetry?.sqlCount ?? -1).toBeLessThanOrEqual(10);
        expect([...audience.sessionIds].sort()).toEqual([...expectedSessionIds].sort());
    });

    it("W3: sweepSep3415WebhookSubscriptionRenewalsV1 overlaps upstream renewals and batches DB updates", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-w87-w3-${randomUUID()}` },
            select: { id: true },
        });
        const now = new Date("2026-12-11T08:00:00.000Z");
        const soonExpiresAt = new Date(now.getTime() + 60_000).toISOString();
        const extendedExpiresAt = new Date(now.getTime() + 3_600_000).toISOString();

        const renewableIds: string[] = [];
        const warnIds: string[] = [];
        let alreadyWarnedId = "";

        const seedEndpoint = async (params: {
            subscriptionId: string;
            requiresMachineOnlySecret: boolean;
            warningCode?: string;
        }) => {
            const route = await db.pluginWebhookRoute.create({
                data: {
                    opaqueRouteId: `route-${randomUUID()}`,
                    routingKind: "accountEndpoint",
                    verifierKind: "standard_webhooks_v1",
                    enabled: true,
                },
                select: { id: true },
            });
            const ep = await db.pluginWebhookEndpoint.create({
                data: {
                    id: `ep-${randomUUID()}`,
                    routeId: route.id,
                    accountId: account.id,
                    pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
                    webhookContributionId: "mcp.event.webhook",
                    handlerActionId: "mcp.event.handle",
                    sourceInstanceId: `src-${params.subscriptionId}`,
                    routingKind: "accountEndpoint",
                    enabled: true,
                    routingPolicy: {
                        sep3415Subscription: {
                            v: 1,
                            subscriptionId: params.subscriptionId,
                            eventName: "issues.opened",
                            callbackUrl: "https://home.happier.example/webhooks/test",
                            expiresAt: soonExpiresAt,
                            requiresMachineOnlySecret: params.requiresMachineOnlySecret,
                            ...(params.warningCode ? { warningCode: params.warningCode } : {}),
                        },
                    },
                },
                select: { id: true },
            });
            return ep.id;
        };

        // 8 home-renewable endpoints: 6 succeed, 1 throws transient error, 1 returns skipped
        for (let i = 0; i < 8; i += 1) {
            const subId = i === 6 ? "sub-throw" : i === 7 ? "sub-skip" : `sub-renew-${i}`;
            renewableIds.push(await seedEndpoint({ subscriptionId: subId, requiresMachineOnlySecret: false }));
        }
        // 3 newly warned endpoints + 1 already warned endpoint
        for (let i = 0; i < 3; i += 1) {
            warnIds.push(await seedEndpoint({ subscriptionId: `sub-warn-${i}`, requiresMachineOnlySecret: true }));
        }
        alreadyWarnedId = await seedEndpoint({
            subscriptionId: "sub-already-warned",
            requiresMachineOnlySecret: true,
            warningCode: "mcp_webhook_subscription_expiring_machine_required",
        });

        let inFlight = 0;
        let peakInFlight = 0;
        const { result: sweep, summary: telemetry } = await captureSqlTelemetry(async () =>
            sweepSep3415WebhookSubscriptionRenewalsV1({
                now,
                batchSize: 50,
                renewSubscription: async (input) => {
                    inFlight += 1;
                    peakInFlight = Math.max(peakInFlight, inFlight);
                    try {
                        await sleep(20);
                        if (input.subscriptionId === "sub-throw") {
                            throw new Error("upstream_503");
                        }
                        if (input.subscriptionId === "sub-skip") {
                            return { skipped: true };
                        }
                        return { expiresAt: extendedExpiresAt };
                    } finally {
                        inFlight -= 1;
                    }
                },
            }),
        );

        const endpointUpdates = (telemetry?.sqlFingerprints ?? []).filter(
            (f) => f.table === "PluginWebhookEndpoint" && f.verb.toUpperCase() === "UPDATE",
        ).reduce((sum, f) => sum + f.count, 0);

        // Cost contract: parallel upstream renewals (peak >= 4) & batched DB update (<= 1 UPDATE, was 9).
        expect(peakInFlight).toBeGreaterThanOrEqual(4);
        expect(endpointUpdates).toBeLessThanOrEqual(1);

        // Behavioral parity
        expect(sweep).toEqual({ examined: 12, renewed: 6, warned: 3 });

        const renewedRows = await db.pluginWebhookEndpoint.findMany({
            where: { id: { in: renewableIds.slice(0, 6) } },
            select: { id: true, routingPolicy: true },
        });
        for (const row of renewedRows) {
            const sub = (row.routingPolicy as { sep3415Subscription: Record<string, unknown> }).sep3415Subscription;
            expect(sub.expiresAt).toBe(extendedExpiresAt);
            expect(sub.renewedAt).toBe(now.toISOString());
            expect(sub.warningCode).toBeUndefined();
        }
        // Failed & skipped endpoints unchanged
        const untouchedRows = await db.pluginWebhookEndpoint.findMany({
            where: { id: { in: renewableIds.slice(6, 8) } },
            select: { routingPolicy: true },
        });
        for (const row of untouchedRows) {
            const sub = (row.routingPolicy as { sep3415Subscription: Record<string, unknown> }).sep3415Subscription;
            expect(sub.expiresAt).toBe(soonExpiresAt);
            expect(sub.renewedAt).toBeUndefined();
        }
        // Newly warned endpoints persisted warningCode; already warned stayed valid
        const warnedRows = await db.pluginWebhookEndpoint.findMany({
            where: { id: { in: [...warnIds, alreadyWarnedId] } },
            select: { routingPolicy: true },
        });
        for (const row of warnedRows) {
            const sub = (row.routingPolicy as { sep3415Subscription: Record<string, unknown> }).sep3415Subscription;
            expect(sub.warningCode).toBe("mcp_webhook_subscription_expiring_machine_required");
        }
    });

    it("W4: markPluginWebhookRoutesAccountsChangedInTxV1 batches shared-route AccountChange updates instead of N serial marks", async () => {
        const pluginId = "plugin.w87.shared-webhook";
        const route = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId: `shared-route-${randomUUID()}`,
                routingKind: "providerInstallation",
                verifierKind: "github_hmac_sha256_v1",
                operatorPluginId: pluginId,
                operatorWebhookContributionId: "gh.webhook",
                enabled: true,
            },
            select: { id: true },
        });
        const accountIds: string[] = [];
        for (let i = 0; i < 12; i += 1) {
            const account = await db.account.create({
                data: { publicKey: `pk-w87-w4-${i}-${randomUUID()}` },
                select: { id: true },
            });
            accountIds.push(account.id);
            await db.pluginWebhookEndpoint.create({
                data: {
                    id: `ep-w4-${i}-${randomUUID()}`,
                    routeId: route.id,
                    accountId: account.id,
                    pluginId,
                    webhookContributionId: "gh.webhook",
                    handlerActionId: "gh.handle",
                    sourceInstanceId: `inst-${i}`,
                    routingKind: "providerInstallation",
                    providerInstallationId: `install-${i}`,
                    enabled: true,
                },
            });
        }

        const { summary: telemetry } = await captureSqlTelemetry(async () => {
            await inTx(async (tx) => {
                await markPluginWebhookRoutesAccountsChangedInTxV1(tx, [route.id]);
            });
        });

        const accountUpdates = (telemetry?.sqlFingerprints ?? []).filter(
            (f) => f.table === "Account" && f.verb.toUpperCase() === "UPDATE",
        ).reduce((sum, f) => sum + f.count, 0);

        // Cost contract: batched Account seq update (<= 2 UPDATEs, was 12) and bounded total SQL (<= 10, was ~37).
        expect(accountUpdates).toBeLessThanOrEqual(2);
        expect((telemetry?.sqlCount ?? -1)).toBeLessThanOrEqual(10);

        // Behavioral parity: every Account seq incremented and exact AccountChange written.
        const expectedEntityId = buildPluginDomainAccountChangeEntityId({
            pluginDomain: "webhook",
            pluginId,
        });
        const changes = await db.accountChange.findMany({
            where: { accountId: { in: accountIds }, kind: "pluginDomain", entityId: expectedEntityId },
            select: { accountId: true, cursor: true, hint: true },
        });
        expect(changes).toHaveLength(12);
        for (const change of changes) {
            expect(change.cursor).toBe(1);
            expect(change.hint).toEqual({ pluginDomain: "webhook", pluginId });
        }
    });
});

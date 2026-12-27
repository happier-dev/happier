import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AutomationDefinitionCreateRequestSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { AutomationTriggerIdSchema } from "@happier-dev/protocol/automations/automationTriggerIdentity";
import { HOME_MONITOR_EVENT_REFS_V1 } from "@happier-dev/protocol/deployments/healthCheckV1";
import { formatPluginWebhookEndpointIdV1 } from "@happier-dev/protocol/plugins/webhooks/endpointV1";

import { createAutomation } from "@/app/automations/automationCrudService";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";
import { setHomeMonitor } from "./homeMonitorPlacement";
import { startHomeMonitorWorker } from "./homeMonitorWorker";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "home-monitor-cost-", initAuth: false });
}, 120_000);
afterAll(async () => {
    await harness?.close();
});

describe("homeMonitorWorker batch drain & self-hosted admission cost contract", () => {
    it("reads heartbeat and Machine observations once per due wave", async () => {
        vi.stubEnv("HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED", "1");
        const now = Date.now();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: "{}",
            lastActiveAt: new Date(now), active: true,
        } });
        const automation = await createAutomation({
            accountId: account.id,
            input: AutomationDefinitionCreateRequestSchema.parse({
                automationId: randomUUID(), name: "Observation wave", enabled: true,
                executionRecipe: {
                    v: 1, templateVersion: 1, triggerEvidence: null,
                    target: { kind: "contributedAction", action: { pluginId: "com.example.jobs", localId: "investigate" } },
                    template: { t: "plain", v: { v: 1, prompt: "", actionInput: { kind: "eventPayload" } } },
                },
                assignments: [{ machineId: machine.id }], triggers: [],
            }),
        });
        const route = await db.pluginWebhookRoute.create({
            data: { opaqueRouteId: randomUUID(), verifierKind: "capabilityUrl_v1", routingKind: "accountEndpoint" },
        });
        const endpoint = await db.pluginWebhookEndpoint.create({ data: {
            id: formatPluginWebhookEndpointIdV1(randomBytes(16)), accountId: account.id,
            pluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId, webhookContributionId: "health-heartbeat",
            sourceInstanceId: randomUUID(), checkId: "heartbeat", routeId: route.id,
            setupKind: "capabilityUrlV1", routingKind: "accountEndpoint", lastAcceptedAt: new Date(now),
        } });
        const heartbeat = { kind: "heartbeat", target: { webhookEndpointId: endpoint.id, graceMs: 0 } } as const;
        const daemonOffline = { kind: "daemon_offline", target: { machineId: machine.id } } as const;
        const triggerIds = [];
        for (const definition of [heartbeat, daemonOffline, heartbeat, daemonOffline]) {
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            triggerIds.push(triggerId);
            expect(await setHomeMonitor({ accountId: account.id, now: new Date(now), input: {
                placement: "server", automationId: automation.id, triggerId, expectedRevision: null,
                definition: { ...definition, intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 2 },
            } })).toMatchObject({ ok: true });
        }
        const observations = { Machine: 0, PluginWebhookEndpoint: 0 };
        const stopObserving = observePrismaRequests(db, { before: request => {
            if ((request.model === "Machine" || request.model === "PluginWebhookEndpoint")
                && (request.action === "findFirst" || request.action === "findMany")) observations[request.model] += 1;
        } });
        const worker = startHomeMonitorWorker({ now: () => now, arm: () => () => {} });
        try {
            await worker.settled();
            const settled = await db.automationTrigger.findMany({ where: { id: { in: triggerIds } }, select: { definitionEnvelope: true } });
            expect(settled).toHaveLength(triggerIds.length);
            expect(settled.map(row => JSON.parse(row.definitionEnvelope ?? "{}"))).toEqual(
                triggerIds.map(() => expect.objectContaining({ previousStatus: "up" })),
            );
            expect(observations).toEqual({ Machine: 1, PluginWebhookEndpoint: 1 });
        } finally {
            await worker.stop();
            stopObserving();
            vi.unstubAllEnvs();
            await db.automationTrigger.updateMany({ where: { id: { in: triggerIds } }, data: { enabled: false, scheduledAt: null } });
        }
    });

    it("drains 32 due HTTP monitors with batched trigger discovery and 1 HomeSettings read instead of per-monitor findFirst + tx", async () => {
        const MONITOR_COUNT = 32;
        const CONCURRENCY = 16;
        vi.stubEnv("HAPPIER_HOME_MONITOR_CONCURRENCY", String(CONCURRENCY));

        const now = Date.now();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: "{}" },
        });
        const automation = await createAutomation({
            accountId: account.id,
            input: AutomationDefinitionCreateRequestSchema.parse({
                automationId: randomUUID(),
                name: "Bulk monitors",
                enabled: true,
                executionRecipe: {
                    v: 1,
                    templateVersion: 1,
                    triggerEvidence: null,
                    target: { kind: "contributedAction", action: { pluginId: "com.example.jobs", localId: "investigate" } },
                    template: { t: "plain", v: { v: 1, prompt: "", actionInput: { kind: "eventPayload" } } },
                },
                assignments: [{ machineId: machine.id }],
                triggers: [],
            }),
        });

        const triggerIds: string[] = [];
        for (let i = 0; i < MONITOR_COUNT; i += 1) {
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            triggerIds.push(triggerId);
            const placed = await setHomeMonitor({
                accountId: account.id,
                now: new Date(now - (MONITOR_COUNT - i)),
                input: {
                    placement: "server",
                    automationId: automation.id,
                    triggerId,
                    expectedRevision: null,
                    definition: {
                        kind: "http",
                        target: { endpoint: `https://example.com/m-${i}`, expectStatus: 200 },
                        intervalSeconds: 60,
                        timeoutMs: 30_000,
                        consecutiveFailuresBeforeAlerting: 2,
                    },
                },
            });
            expect(placed).toMatchObject({ ok: true });
        }

        let triggerReadQueries = 0;
        let homeSettingsReads = 0;
        const stopObserving = observePrismaRequests(db, {
            before: (request) => {
                if (request.model === "AutomationTrigger" && (request.action === "findFirst" || request.action === "findMany")) {
                    triggerReadQueries += 1;
                }
                if (request.model === "HomeSettings") {
                    homeSettingsReads += 1;
                }
            },
        });

        let probes = 0;
        const worker = startHomeMonitorWorker({
            now: () => now,
            arm: () => () => {},
            http: async () => {
                probes += 1;
                return 200;
            },
        });

        try {
            await worker.settled();
            expect(probes).toBe(MONITOR_COUNT);
            // Before fix: 32+ per-monitor findFirsts + up to 32 completion wakes (~65 reads)
            // and 32 HomeSettings reads inside 32 probe-admission transactions.
            // After fix: batched findMany + single wave HomeSettings read (<= 10 trigger reads, <= 4 HomeSettings reads).
            expect(triggerReadQueries).toBeLessThanOrEqual(10);
            expect(homeSettingsReads).toBeLessThanOrEqual(4);
        } finally {
            await worker.stop();
            stopObserving();
            await db.automationTrigger.updateMany({
                where: { id: { in: triggerIds } },
                data: { enabled: false, scheduledAt: null },
            });
            vi.unstubAllEnvs();
        }
    });
});

import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import {
    admitAccountWritePolicy,
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    AutomationSourceSelectorIdV1Schema,
    encodePlainArtifactStoredContent,
    AutomationTriggerIdSchema,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
} from "@happier-dev/protocol";
import type { AutomationEventFilterV1 } from "@happier-dev/protocol/automations/automationEventFilterV1";
import {
    AutomationDefinitionDetailSchema,
    AutomationDefinitionListResponseSchema,
    AutomationV3RunListResponseSchema,
} from "@happier-dev/protocol/automations/automationApiV3";
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import { formatPluginWebhookEndpointIdV1 } from "@happier-dev/protocol/plugins/webhooks/endpointV1";
import {
    MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1,
    ManagedPluginWebhookRequestV1Schema,
} from "@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1";
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from "@happier-dev/protocol/socketRpc";
import {
    buildSep3415EventDedupeKeyV1,
    MCP_PROTOCOL_VERSION_2026_07_28,
    MCP_PROTOCOL_VERSION_META_KEY,
    SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
    McpUntrustedExternalEventEnvelopeV1Schema,
} from "@happier-dev/protocol/mcp/protocol2026V1";

import { applyAccountEncryptionTransitionInTx } from "@/app/encryption/accountEncryptionTransition";
import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { registerPluginWebhookIngressRoute } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute";
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import type { ForwardManagedPluginWebhookOperation } from "@/app/api/socket/managedPluginWebhookDispatcher";
import { connectAutomationWorkerRuntime } from "@/app/api/socket/workerSocket";
import { startAutomationScheduleWorker } from "@/app/automations/automationScheduleWorker";
import { emitAutomationScheduleWake } from "@/app/automations/automationScheduleWake";
import { eventRouter } from "@/app/events/eventRouter";
import { readRetentionPolicyFromEnv } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { runRetentionDryRun } from "@/app/retention/runtime/runRetentionDryRun";
import { runRetentionSweep } from "@/app/retention/runtime/runRetentionSweep";
import { prepareServerRoleWork } from "@/app/workers/serverRoleWork";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import {
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent,
} from "@happier-dev/protocol/machines/machineStoredContent";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { startTeamCredentialActionSocketPresence } from "@/testkit/teamCredentialActionSocketPresence.testkit";
import { chargePluginWebhookWorkingBytesV1, createPluginWebhookProcessAdmissionV1 } from "./admission";
import { createInitialPluginWebhookCredentialV1 } from "./credentialStore";
import { retargetPluginWebhookEndpointV1, stageManagedSep3415WebhookEndpointTx } from "./endpointStore";
import { readStoredSep3415SubscriptionMetadata } from "./sep3415SubscriptionMetadata";
import * as outboundIdentityFetch from "@/app/net/outboundIdentityFetch";
import { resolveActivePluginWebhookEndpointV1 } from "./routeStore";
import {
    admitVerifiedSep3415WebhookEndpointV1,
    buildSep3415EventSourceIdentityV1,
    evaluateSep3415WebhookSubscriptionRenewalV1,
    renewManagedSep3415WebhooksOnMachineOnline,
    renewSep3415WebhookSubscriptionOverHttpV1,
    setupSep3415WebhookSubscriptionV1,
    publishLapsedSep3415WebhookGrantsV1,
    sweepSep3415WebhookSubscriptionRenewalsV1,
} from "./sep3415WebhookIngress";
import { seedOfflineAutomationTriggerFixture, SIGNING_SECRET, signStandardWebhook } from './sep3415WebhookIngress.testkit';

vi.mock("@/app/net/outboundIdentityFetch", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/app/net/outboundIdentityFetch")>(),
    createOutboundFetch: (await import("@/testkit/outboundFetchViaGlobalFetch")).createOutboundFetch,
}));

const SERVER_IDENTITY_ID = "srv_sep3415WebhookIngress1";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: "happier-sep3415-webhook-",
        initAuth: true,
        initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID },
    });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

async function readWebhookTriggerFromAutomationList(
    app: ReturnType<typeof createAuthenticatedTestApp>,
    fixture: Awaited<ReturnType<typeof seedOfflineAutomationTriggerFixture>>,
) {
    const response = await app.inject({
        method: "GET",
        url: "/v3/automations",
        headers: { "x-test-user-id": fixture.account.id },
    });
    expect(response.statusCode).toBe(200);
    const { automations } = AutomationDefinitionListResponseSchema.parse(response.json());
    const trigger = automations.find(({ id }) => id === fixture.automation.id)?.triggers
        .find(({ id }) => id === fixture.triggerId);
    expect(trigger).toBeDefined();
    return trigger;
}


async function resetWebhookHistoryGap(
    app: ReturnType<typeof createAuthenticatedTestApp>,
    fixture: Awaited<ReturnType<typeof seedOfflineAutomationTriggerFixture>>,
    { accountId = fixture.account.id, authTokenKind = "account", triggerRevision = 1 } = {},
) {
    return await app.inject({
        method: "POST",
        url: "/v3/automations/triggers/history-gap-reset",
        headers: { "x-test-user-id": accountId, "x-test-auth-token-kind": authTokenKind },
        payload: { automationId: fixture.automation.id, triggerId: fixture.triggerId, triggerRevision, sourceSelectorId: fixture.sourceSelectorId },
    });
}

async function setupShortGrant(
    fixture: Awaited<ReturnType<typeof seedOfflineAutomationTriggerFixture>>,
    expiry: Date,
    options: Readonly<{ endpointUrl?: string; machine?: boolean }>,
) {
    return await setupSep3415WebhookSubscriptionV1({
        accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
        triggerRevision: 1, serverId: "example-events", eventName: "tasks.created", publicBaseUrl: "https://home.happier.example",
        ...(options.machine ? { target: { machineId: fixture.machineId, installationId: "declaring-installation", materializationId: "declaring-materialization" } } : {}),
        subscribe: async () => ({
            subscription: { id: fixture.triggerId, refreshBefore: expiry.toISOString() },
            requiresMachineOnlySecret: options.machine ?? false,
            homeRenewalUrl: options.endpointUrl,
        }),
    });
}

async function useRealWebhookOutboundPolicy(
    network: Pick<outboundIdentityFetch.CreateOutboundFetchInput, "resolveAddresses"> & { fetchAtBoundary?: typeof globalThis.fetch },
) {
    const actual = await vi.importActual<typeof outboundIdentityFetch>("@/app/net/outboundIdentityFetch");
    return vi.spyOn(outboundIdentityFetch, "createOutboundFetch")
        .mockImplementationOnce(options => actual.createOutboundFetch({ ...options, ...network }));
}

async function readGrant(id: string) {
    const { routingPolicy } = await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id }, select: { routingPolicy: true } });
    return readStoredSep3415SubscriptionMetadata(routingPolicy);
}

async function seedDeadlineCron(automationId: string, nextRunAt: Date) {
    return await db.automationTrigger.create({
        data: {
            automationId, kind: "schedule", enabled: true,
            scheduleKind: "cron", scheduleExpr: "* * * * *", timezone: "UTC", nextRunAt,
        },
    });
}

async function withShortGrantScheduleWorker(
    run: (input: {
        fixture: Awaited<ReturnType<typeof seedOfflineAutomationTriggerFixture>>;
        cronId: string;
        now: number;
        armed: (deadline: number, times?: number) => Promise<void>;
        advance: (deadline: number) => Promise<void>;
        restart: () => Promise<void>;
    }) => Promise<void>,
    options: Readonly<{ forward?: ForwardManagedPluginWebhookOperation; cronDelay?: number }> = {},
) {
    const now = new Date("2026-12-27T12:00:00.000Z").getTime();
    const fixture = await seedOfflineAutomationTriggerFixture();
    const cronDelay = options.cronDelay ?? 900_000;
    const cron = await seedDeadlineCron(fixture.automation.id, new Date(now + cronDelay));
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(now);
    const deadlines: number[] = [];
    const timeout = globalThis.setTimeout;
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay, ...args) => {
        if (typeof delay === "number") deadlines.push(Date.now() + delay);
        return timeout(callback, delay, ...args);
    });
    const start = () => startAutomationScheduleWorker({
        readMachinePresence: async () => ({ state: "known", machineIds: new Set<string>() }),
        forwardManagedPluginWebhook: options.forward,
    });
    let worker = start();
    const restart = async () => {
        await worker.stop();
        deadlines.length = 0;
        worker = start();
    };
    const armed = async (deadline: number, times = 1) => {
        await vi.waitFor(() => expect(deadlines.filter(value => value === deadline).length).toBeGreaterThanOrEqual(times));
    };
    const advance = async (deadline: number) => {
        await vi.advanceTimersByTimeAsync(Math.max(0, deadline - Date.now()));
    };
    try {
        await armed(now + cronDelay);
        await run({ fixture, cronId: cron.id, now, armed, advance, restart });
    } finally {
        await worker.stop();
        timer.mockRestore();
        vi.useRealTimers();
        await db.automation.update({ where: { id: fixture.automation.id }, data: { enabled: false } });
    }
}

async function setupSep3415WebhookSubscriptionAt(
    now: Date,
    params: Parameters<typeof setupSep3415WebhookSubscriptionV1>[0],
) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    try {
        return await setupSep3415WebhookSubscriptionV1(params);
    } finally {
        vi.useRealTimers();
    }
}

describe("SEP-3415 Standard Webhooks -> Home durablePush ingress", () => {
    it("declines new subscriptions with a typed result when the Home uses a private Broker", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const subscribe = vi.fn();
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.test');
        try {
            await expect(setupSep3415WebhookSubscriptionV1({
                accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
                triggerRevision: 1, publicBaseUrl: 'https://home.happier.example',
                serverId: 'linear-server', eventName: 'issues.opened', subscribe,
            })).rejects.toMatchObject({ code: 'broker_operation_unavailable' });
            expect(subscribe).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("refuses an initial grant that expires before setup settles and discards the staged route", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const before = await db.automationTrigger.findUniqueOrThrow({ where: { id: fixture.triggerId }, select: { webhookEndpointId: true } });
        let stagedEndpointId = "";
        await expect(setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
            triggerRevision: 1, serverId: "linear-server", eventName: "issues.opened",
            publicBaseUrl: "https://home.happier.example",
            subscribe: async ({ endpointId }) => {
                stagedEndpointId = endpointId;
                return {
                    subscription: { id: "expired-grant", refreshBefore: new Date().toISOString() },
                    requiresMachineOnlySecret: false,
                };
            },
        })).rejects.toMatchObject({ code: "mcp_webhook_subscription_invalid" });
        expect(stagedEndpointId).toBeTruthy();
        await expect(db.pluginWebhookEndpoint.findUnique({ where: { id: stagedEndpointId } })).resolves.toBeNull();
        await expect(db.automationTrigger.findUnique({ where: { id: fixture.triggerId } })).resolves.toMatchObject(before);
    });

    it.each([
        { expiry: "future", refusal: false },
        { expiry: "none", refusal: false },
        { expiry: "future", refusal: true },
        { expiry: "future", refusal: false, expiredReplacement: true },
    ])("registers an ended webhook on resume (expiry: $expiry, computer refuses: $refusal, expired replacement: $expiredReplacement)", async ({ expiry, refusal, expiredReplacement }) => {
        const source = { serverId: "linear-server", eventName: "issues.opened", delivery: "webhook" } as const;
        const fixture = await seedOfflineAutomationTriggerFixture(null, undefined, source);
        const publicBaseUrl = "https://home.happier.example";
        const originalGrantId = "ended-grant";
        const replacementGrantId = "replacement-grant";
        const expiresAt = expiry === "future" ? new Date(Date.now() + 300_000).toISOString() : null;
        const target = { machineId: fixture.machineId, installationId: "declaring-installation", materializationId: "declaring-materialization" };
        let deliveryKey: Buffer | undefined;
        const grant = await setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
            triggerRevision: 1, ...source, publicBaseUrl, target,
            subscribe: async ({ signingSecret }) => {
                deliveryKey = Buffer.from(signingSecret.slice("whsec_".length), "base64");
                return {
                    subscription: { id: originalGrantId, refreshBefore: expiresAt },
                    requiresMachineOnlySecret: true,
                };
            },
        });
        const calls: { operationId: string; publicUrl: string; sameSigningKey: boolean }[] = [];
        const forward: ForwardManagedPluginWebhookOperation = async ({ operation }) => {
            if (operation.kind !== "subscribeSep3415") return { kind: "unavailable", code: "target_unavailable" };
            calls.push({
                operationId: operation.operationId, publicUrl: operation.publicUrl,
                sameSigningKey: operation.signingSecret !== undefined
                    && deliveryKey?.equals(Buffer.from(operation.signingSecret.slice("whsec_".length), "base64")) === true,
            });
            return refusal ? { kind: "unavailable", code: "target_unavailable" } : {
                kind: "subscribedSep3415",
                subscription: { id: replacementGrantId, refreshBefore: expiredReplacement ? new Date().toISOString() : null },
                requiresMachineOnlySecret: true,
            };
        };
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", publicBaseUrl);
        try {
            await withAuthenticatedTestApp(app => {
                app.decorate("forwardManagedPluginWebhookToMachine", forward);
                registerAutomationV3Routes(app);
                registerPluginWebhookIngressRoute(app, {
                    env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" },
                    processAdmission: createPluginWebhookProcessAdmissionV1({
                        maxRequests: 16, maxWorkingBytes: chargePluginWebhookWorkingBytesV1(16_384),
                    }),
                    distributedAdmission: { acquire: async () => ({ ok: true as const, release: async () => {} }) },
                });
            }, async app => {
                const deliver = async (subscriptionId: string, payload: object) => {
                    const webhookId = randomUUID();
                    const webhookTimestamp = String(Math.floor(Date.now() / 1_000));
                    const rawBody = Buffer.from(JSON.stringify(payload));
                    return await app.inject({
                        method: "POST", url: new URL(grant.callbackUrl).pathname,
                        headers: {
                            "content-type": "application/json",
                            "x-mcp-subscription-id": subscriptionId,
                            "webhook-id": webhookId,
                            "webhook-timestamp": webhookTimestamp,
                            "webhook-signature": signStandardWebhook({ keyBytes: deliveryKey, webhookId, webhookTimestamp, rawBody }),
                        },
                        payload: rawBody,
                    });
                };
                const ended = await deliver(originalGrantId, {
                    type: "terminated", error: { code: -32024, message: "Access denied" },
                });
                expect(ended.statusCode).toBe(202);
                expect(await readWebhookTriggerFromAutomationList(app, fixture)).toHaveProperty("webhookDeliveryAttention", "terminated");

                const patch = async (enabled: boolean, expectedRevision: number) => {
                    const response = await app.inject({
                        method: "PATCH", url: `/v3/automations/${fixture.automation.id}/triggers`,
                        headers: { "x-test-user-id": fixture.account.id },
                        payload: { triggerId: fixture.triggerId, expectedRevision, enabled },
                    });
                    expect(response.statusCode).toBe(200);
                    return AutomationDefinitionDetailSchema.parse(response.json());
                };
                const paused = await patch(false, 1);
                expect(calls).toHaveLength(0);
                const resumed = await patch(true, paused.triggers[0]!.revision);
                expect(calls).toEqual([{ operationId: `${grant.endpointId}:subscribe`, publicUrl: grant.callbackUrl, sameSigningKey: true }]);
                expect(resumed.managedSep3415Webhooks).toEqual([{ triggerId: fixture.triggerId, result: refusal
                    ? { kind: "unavailable", code: "target_unavailable" }
                    : expiredReplacement
                        ? { kind: "unavailable", code: "mcp_webhook_subscription_invalid" }
                        : { kind: "webhook" } }]);
                const trigger = await readWebhookTriggerFromAutomationList(app, fixture);
                if (refusal || expiredReplacement) {
                    expect(trigger).toHaveProperty("webhookDeliveryAttention", "terminated");
                    expect(await readGrant(grant.endpointId)).toMatchObject({ subscriptionId: originalGrantId, expiresAt });
                    return;
                }

                expect(trigger).not.toHaveProperty("webhookDeliveryAttention");
                expect(await readGrant(grant.endpointId)).toMatchObject({ subscriptionId: replacementGrantId });
                expect(await db.automationRun.count({ where: { automationId: fixture.automation.id } })).toBe(0);
                const delivered = await deliver(replacementGrantId, {
                    eventId: randomUUID(), name: source.eventName, timestamp: new Date().toISOString(), data: {},
                });
                expect(delivered.statusCode).toBe(202);
                expect(await db.automationRun.count({ where: { automationId: fixture.automation.id } })).toBe(1);
            });
        } finally {
            vi.unstubAllEnvs();
            await db.pluginWebhookEndpoint.update({ where: { id: grant.endpointId }, data: { enabled: false } });
            await db.automation.update({ where: { id: fixture.automation.id }, data: { enabled: false } });
        }
    });

    it.each([
        { label: "online Machine", unavailable: false, homeRefuses: false, sweepFirst: false },
        { label: "unavailable Machine", unavailable: true, homeRefuses: false, sweepFirst: false },
        { label: "Home refusal during save", unavailable: false, homeRefuses: true, sweepFirst: false },
        { label: "Home refusal before save", unavailable: false, homeRefuses: true, sweepFirst: true },
        { label: "Home DNS failure during save", unavailable: false, homeRefuses: false, sweepFirst: false, dnsFailure: true },
    ])("renews an expired grant when resuming its trigger ($label)", async ({ unavailable, homeRefuses, sweepFirst, dnsFailure }) => {
        const source = { serverId: "linear-server", eventName: "issues.opened", delivery: "webhook" } as const;
        const fixture = await seedOfflineAutomationTriggerFixture(null, undefined, source);
        const publicBaseUrl = "https://home.happier.example";
        const now = Date.now();
        const expiresAt = new Date(now - 60_000).toISOString();
        const refreshedExpiry = new Date(now + 300_000).toISOString();
        const target = { machineId: fixture.machineId, installationId: "declaring-installation", materializationId: "declaring-materialization" };
        const url = dnsFailure ? "https://mcp.internal.example/mcp" : "https://mcp.linear.example/mcp";
        const routesThroughHome = homeRefuses || dnsFailure;
        const oldHomeRenewal = { url, argumentHeaders: { "Mcp-Param-Team": "ENG" } };
        let deliveryKey: Buffer | undefined;
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(expiresAt).getTime() - 60_000);
        const grant = await setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
            triggerRevision: 1, ...source, publicBaseUrl, target,
            subscribe: async ({ signingSecret }) => {
                deliveryKey = Buffer.from(signingSecret.slice("whsec_".length), "base64");
                return {
                    subscription: {
                        id: "original-grant", refreshBefore: expiresAt, cursor: "saved-position",
                        ...(routesThroughHome ? { homeRenewal: oldHomeRenewal } : {}),
                    },
                    requiresMachineOnlySecret: !routesThroughHome,
                };
            },
        }).finally(() => vi.useRealTimers());
        const requests: (string | null)[] = [];
        const fetchSpy = homeRefuses ? vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
            if (String(input) !== url) throw new Error("Unexpected renewal endpoint");
            requests.push(new Headers(init?.headers).get("mcp-param-team"));
            return new Response(null, { status: 400 });
        }) : undefined;
        const resolveAddresses = vi.fn(async () => []);
        const outboundSpy = dnsFailure ? await useRealWebhookOutboundPolicy({ resolveAddresses }) : undefined;
        const calls: { operationId: string; cursor?: string }[] = [];
        let resumeObservationStartsAt: Date | null | undefined;
        const forward: ForwardManagedPluginWebhookOperation = async ({ operation }) => {
            if (operation.kind !== "subscribeSep3415") return { kind: "unavailable", code: "target_unavailable" };
            calls.push({ operationId: operation.operationId, cursor: operation.cursor });
            if (homeRefuses) {
                const current = await readGrant(grant.endpointId);
                expect(current).not.toHaveProperty("homeRenewal");
                expect(current).not.toHaveProperty("mcpEndpointUrl");
                expect(current).toHaveProperty("warningCode", "mcp_webhook_subscription_expiring_machine_required");
            }
            if (dnsFailure) {
                const current = await readGrant(grant.endpointId);
                expect(current).toHaveProperty("homeRenewal", oldHomeRenewal);
                expect(current).not.toHaveProperty("warningCode");
            }
            ({ observationStartsAt: resumeObservationStartsAt } = await db.automationTrigger.findUniqueOrThrow({
                where: { id: fixture.triggerId },
                select: { observationStartsAt: true },
            }));
            return unavailable ? { kind: "unavailable", code: "target_unavailable" } : {
                kind: "subscribedSep3415",
                subscription: {
                    id: "renewed-grant", refreshBefore: refreshedExpiry,
                    ...(dnsFailure ? { homeRenewal: oldHomeRenewal } : {}),
                },
                requiresMachineOnlySecret: !dnsFailure,
            };
        };
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", publicBaseUrl);
        try {
            await withAuthenticatedTestApp(app => {
                app.decorate("forwardManagedPluginWebhookToMachine", forward);
                registerAutomationV3Routes(app);
                registerPluginWebhookIngressRoute(app, {
                    env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" },
                    processAdmission: createPluginWebhookProcessAdmissionV1({
                        maxRequests: 16, maxWorkingBytes: chargePluginWebhookWorkingBytesV1(16_384),
                    }),
                    distributedAdmission: { acquire: async () => ({ ok: true as const, release: async () => {} }) },
                });
            }, async app => {
                const patch = async (enabled: boolean, expectedRevision: number) => {
                    const response = await app.inject({
                        method: "PATCH", url: `/v3/automations/${fixture.automation.id}/triggers`,
                        headers: { "x-test-user-id": fixture.account.id },
                        payload: { triggerId: fixture.triggerId, expectedRevision, enabled },
                    });
                    expect(response.statusCode).toBe(200);
                    return AutomationDefinitionDetailSchema.parse(response.json());
                };
                if (sweepFirst) {
                    await sweepSep3415WebhookSubscriptionRenewalsV1({
                        batchSize: 500, now: new Date(),
                        renewSubscription: input => input.endpointId === grant.endpointId
                            ? renewSep3415WebhookSubscriptionOverHttpV1(input) : Promise.resolve({ skipped: true }),
                    });
                    expect(requests).toEqual(["ENG"]);
                }
                const paused = await patch(false, 1);
                expect(paused.triggers[0]?.enabled).toBe(false);
                expect(calls).toHaveLength(0);
                const resumed = await patch(true, paused.triggers[0]!.revision);
                expect(resumed.triggers[0]?.enabled).toBe(true);
                expect(resumed.managedSep3415Webhooks).toEqual([{ triggerId: fixture.triggerId, result: unavailable
                    ? { kind: "unavailable", code: "target_unavailable" }
                    : { kind: "webhook" } }]);
                expect(calls).toEqual([{ operationId: `${grant.endpointId}:renew:${expiresAt}`, cursor: "saved-position" }]);
                expect(await readGrant(grant.endpointId)).toMatchObject(unavailable
                    ? { subscriptionId: "original-grant", expiresAt }
                    : { subscriptionId: "renewed-grant", expiresAt: refreshedExpiry });
                if (homeRefuses) {
                    expect(requests).toEqual(["ENG"]);
                    const renewed = await readGrant(grant.endpointId);
                    expect(renewed).not.toHaveProperty("homeRenewal");
                    expect(renewed).not.toHaveProperty("mcpEndpointUrl");
                    expect(renewed).not.toHaveProperty("warningCode");
                    expect(renewed).toHaveProperty("requiresMachineOnlySecret", true);
                }
                if (dnsFailure) {
                    expect(resolveAddresses).toHaveBeenCalledWith("mcp.internal.example");
                    expect(await readGrant(grant.endpointId)).toHaveProperty("homeRenewal", oldHomeRenewal);
                }
                const retained = await db.automationTrigger.findUniqueOrThrow({ where: { id: fixture.triggerId } });
                expect(resumeObservationStartsAt).toBeInstanceOf(Date);
                expect(resumeObservationStartsAt).not.toEqual(grant.observation.observationStartsAt);
                expect(retained.observationStartsAt).toEqual(resumeObservationStartsAt);
                if (unavailable) return;

                const webhookId = randomUUID();
                const webhookTimestamp = String(Math.floor(Date.now() / 1_000));
                const rawBody = Buffer.from(JSON.stringify({
                    eventId: randomUUID(), name: source.eventName, timestamp: expiresAt, data: {},
                }));
                const delivered = await app.inject({
                    method: "POST", url: new URL(grant.callbackUrl).pathname,
                    headers: {
                        "content-type": "application/json",
                        "webhook-id": webhookId,
                        "webhook-timestamp": webhookTimestamp,
                        "webhook-signature": signStandardWebhook({ keyBytes: deliveryKey, webhookId, webhookTimestamp, rawBody }),
                    },
                    payload: rawBody,
                });
                expect(delivered.statusCode).toBe(202);
                expect(await db.automationRun.count({ where: { automationId: fixture.automation.id, state: "queued" } })).toBe(1);
            });
        } finally {
            outboundSpy?.mockRestore();
            fetchSpy?.mockRestore();
            vi.unstubAllEnvs();
            await db.pluginWebhookEndpoint.update({ where: { id: grant.endpointId }, data: { enabled: false } });
            await db.automation.update({ where: { id: fixture.automation.id }, data: { enabled: false } });
        }
    });

    it.skipIf(process.platform === "win32")("renews a Machine grant without reconnecting when Home roles are split", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const keys = installationKeyPairFixture();
        const target = { accountId: fixture.account.id, machineId: fixture.machineId, installationId: "declaring-installation" };
        await db.machine.update({ where: { id: fixture.machineId }, data: {
            installationId: target.installationId, installationMlDsa65PublicKey: Uint8Array.from(keys.publicKey),
        } });
        const directory = await mkdtemp(join(tmpdir(), "split-renewal-"));
        const socketPath = join(directory, "api.sock");
        const env = { HAPPIER_AUTOMATION_WORKER_API_SOCKETS: socketPath };
        const app = createAuthenticatedTestApp();
        const presence = startTeamCredentialActionSocketPresence(app);
        const apiRole = prepareServerRoleWork({ env, role: "api", roles: new Set() });
        const workerRole = prepareServerRoleWork({ env, role: "worker", roles: new Set(["connection_worker"]) });
        let stopApi: (() => Promise<void>) | undefined;
        let stopWorker: (() => Promise<void>) | undefined;
        let restoreTimer: (() => void) | undefined;
        try {
            const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
            stopApi = await apiRole.start(app);
            const grant = await setupShortGrant(fixture, new Date(Date.now() + 180_000), { machine: true });
            const daemon = await presence.connect({ baseUrl, ...target, keys });
            const disconnected = vi.fn();
            daemon.on("disconnect", disconnected);
            const method = `${fixture.machineId}:${MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1}`;
            const subscriptions: number[] = [];
            daemon.on(SOCKET_RPC_EVENTS.REQUEST, (packet: SocketRpcRequestPayload, acknowledge: (result: unknown) => void) => {
                const operation = ManagedPluginWebhookRequestV1Schema.safeParse(packet.params);
                if (packet.method !== method || operation.data?.kind !== "subscribeSep3415" || operation.data.endpointId !== grant.endpointId) {
                    acknowledge({ kind: "unavailable", code: "fixture_unavailable" });
                    return;
                }
                const issuedAt = Date.now();
                subscriptions.push(issuedAt);
                acknowledge({ kind: "subscribedSep3415", subscription: { id: fixture.triggerId, refreshBefore: new Date(issuedAt + 300_000).toISOString() },
                    requiresMachineOnlySecret: true });
            });
            daemon.emit(SOCKET_RPC_EVENTS.REGISTER, { method });
            // Registration on startup proves the same authenticated socket and provider boundary can renew.
            await vi.waitFor(async () => {
                expect(subscriptions).toHaveLength(1);
                expect((await readGrant(grant.endpointId))?.expiresAt).toBe(new Date(subscriptions[0]! + 300_000).toISOString());
            });
            const connected = await connectAutomationWorkerRuntime([socketPath]).readMachinePresence(target);
            expect(connected).toMatchObject({ state: "known", machineIds: new Set([fixture.machineId]) });

            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            vi.setSystemTime(subscriptions[0]!);
            const deadline = subscriptions[0]! + 240_000;
            const armed = vi.fn();
            const setTimeout = globalThis.setTimeout;
            const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay, ...args) => {
                if (Date.now() + Number(delay) === deadline) armed();
                return setTimeout(callback, delay, ...args);
            });
            restoreTimer = () => timer.mockRestore();
            stopWorker = await workerRole.start();
            await vi.waitFor(() => expect(armed).toHaveBeenCalled());
            await vi.advanceTimersByTimeAsync(deadline - Date.now());
            await vi.waitFor(async () => {
                const saved = await readGrant(grant.endpointId);
                expect(saved?.warningCode !== undefined || (subscriptions.length === 2
                    && saved?.expiresAt === new Date(subscriptions[1]! + 300_000).toISOString())).toBe(true);
            });
            await vi.advanceTimersByTimeAsync(Math.max(0, deadline + 60_000 - Date.now()));
            expect(daemon.connected).toBe(true);
            expect(disconnected).not.toHaveBeenCalled();
            await withAuthenticatedTestApp(registerAutomationV3Routes, async http => {
                expect(await readWebhookTriggerFromAutomationList(http, fixture)).not.toHaveProperty("webhookDeliveryAttention");
            });
            expect(subscriptions).toHaveLength(2);
            expect(subscriptions[1]).toBeGreaterThanOrEqual(deadline);
            expect(subscriptions[1]).toBeLessThan(deadline + 60_000);
        } finally {
            await stopWorker?.();
            restoreTimer?.();
            vi.useRealTimers();
            await stopApi?.();
            await presence.close();
            await app.close();
            await rm(directory, { recursive: true, force: true });
            await db.automation.update({ where: { id: fixture.automation.id }, data: { enabled: false } });
        }
    });

    it("renews a persisted grant due when the connection worker restarts and arms its next deadline", async () => {
        await withShortGrantScheduleWorker(async ({ fixture, advance, now, armed, restart }) => {
            const calls: number[] = [];
            const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
                calls.push(Date.now());
                const request = JSON.parse(String(init?.body)) as { id: string };
                return Response.json({ jsonrpc: "2.0", id: request.id, result: {
                    resultType: "complete", id: fixture.triggerId, refreshBefore: new Date(Date.now() + 300_000).toISOString(),
                } });
            });
            let endpointId: string | undefined;
            try {
                const grant = await setupShortGrant(fixture, new Date(now + 30_000), { endpointUrl: "https://events.example/mcp" });
                endpointId = grant.endpointId;
                // Too close to renew again before the hourly pass: only its end is left to announce.
                await armed(now + 30_000);
                expect(calls).toEqual([]);

                await restart();
                const restartRenewedAt = await vi.waitFor(async () => {
                    expect(calls).toHaveLength(1);
                    const renewedAt = calls[0]!;
                    expect(renewedAt).toBeLessThan(now + 30_000);
                    expect((await readGrant(grant.endpointId))?.expiresAt).toBe(new Date(renewedAt + 300_000).toISOString());
                    return renewedAt;
                });
                const renewAgainAt = restartRenewedAt + 240_000;
                await armed(renewAgainAt);
                await advance(renewAgainAt);
                await vi.waitFor(async () => {
                    expect(calls).toHaveLength(2);
                    expect((await readGrant(grant.endpointId))?.expiresAt).toBe(new Date(calls[1]! + 300_000).toISOString());
                });
                // The clock can move on while the worker reads the database before it calls the provider.
                expect(calls[1]).toBeGreaterThanOrEqual(renewAgainAt);
                expect(calls[1]).toBeLessThan(restartRenewedAt + 300_000);
            } finally {
                if (endpointId) await db.pluginWebhookEndpoint.update({ where: { id: endpointId }, data: { enabled: false } });
                fetch.mockRestore();
            }
        });
    });

    it("deadline worker renews two consecutive five-minute grants on Home with no computer online", async () => {
        await withShortGrantScheduleWorker(async ({ fixture, advance, now, armed }) => {
            const calls: number[] = [];
            const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
                calls.push(Date.now());
                const request = JSON.parse(String(init?.body)) as { id: string };
                return Response.json({ jsonrpc: "2.0", id: request.id, result: {
                    resultType: "complete", id: fixture.triggerId, refreshBefore: new Date(Date.now() + 300_000).toISOString(),
                } });
            });
            try {
                const grant = await setupShortGrant(fixture, new Date(now + 300_000), { endpointUrl: "https://events.example/mcp" });
                await armed(now + 240_000);
                await advance(now + 240_000);
                await vi.waitFor(async () => {
                    expect(calls).toHaveLength(1);
                    expect((await readGrant(grant.endpointId))?.expiresAt).toBe(new Date(calls[0]! + 300_000).toISOString());
                });
                await armed(calls[0]! + 240_000);
                await advance(calls[0]! + 240_000);
                await vi.waitFor(async () => {
                    expect(calls).toHaveLength(2);
                    expect((await readGrant(grant.endpointId))?.expiresAt).toBe(new Date(calls[1]! + 300_000).toISOString());
                });
                expect(calls[0]).toBeLessThan(now + 300_000);
                expect(calls[1]).toBeLessThan(calls[0]! + 300_000);
            } finally {
                fetch.mockRestore();
            }
        });
    });

    it("deadline worker admits cron while a provider hangs and shows termination after one refused renewal", async () => {
        await withShortGrantScheduleWorker(async ({ fixture, cronId, advance, now, armed }) => {
            const refusal = Promise.withResolvers<Response>();
            let calls = 0;
            const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
                calls += 1;
                return refusal.promise;
            });
            try {
                await setupShortGrant(fixture, new Date(now + 300_000), { endpointUrl: "https://events.example/mcp" });
                // The webhook and first cron have the same deadline: the worker sets it again once it knows the webhook.
                // A second cron runs before the provider answers.
                await armed(now + 240_000, 2);
                await advance(now + 240_000);
                await vi.waitFor(async () => {
                    expect(await db.automationRun.count({ where: { triggerId: cronId } })).toBe(1);
                    expect(calls).toBe(1);
                });
                const later = await seedDeadlineCron(fixture.automation.id, new Date(now + 250_000));
                emitAutomationScheduleWake();
                await armed(now + 250_000);
                await advance(now + 250_000);
                await vi.waitFor(async () => expect(await db.automationRun.count({ where: { triggerId: later.id } })).toBe(1));

                refusal.resolve(new Response(null, { status: 403 }));
                const afterRefusal = await seedDeadlineCron(fixture.automation.id, new Date(now + 252_000));
                emitAutomationScheduleWake();
                await armed(now + 252_000);
                await advance(now + 252_000);
                await vi.waitFor(async () => expect(await db.automationRun.count({ where: { triggerId: afterRefusal.id } })).toBe(1));
                expect(calls).toBe(1);
                await armed(now + 300_000);
                const told = vi.spyOn(eventRouter, "emitUpdate");
                await advance(now + 300_000);
                await vi.waitFor(() => expect(told.mock.calls.filter(([update]) => update.userId === fixture.account.id
                    && update.payload.body.t === "automation-source-status-updated")).toHaveLength(1));
                told.mockRestore();
                await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
                    expect(await readWebhookTriggerFromAutomationList(app, fixture)).toHaveProperty("webhookDeliveryAttention", "terminated");
                });
                expect(calls).toBe(1);
            } finally {
                refusal.resolve(new Response(null, { status: 403 }));
                fetch.mockRestore();
            }
        }, { cronDelay: 240_000 });
    });

    it("deadline worker still renews a due grant when announcing another ended one fails", async () => {
        await withShortGrantScheduleWorker(async ({ fixture, advance, now, armed, restart }) => {
            const ending = await seedOfflineAutomationTriggerFixture();
            const failed = Promise.withResolvers<void>();
            const calls: number[] = [];
            const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
                await failed.promise;
                calls.push(Date.now());
                const request = JSON.parse(String(init?.body)) as { id: string };
                return Response.json({ jsonrpc: "2.0", id: request.id, result: {
                    resultType: "complete", id: fixture.triggerId, refreshBefore: new Date(Date.now() + 300_000).toISOString(),
                } });
            });
            const transaction = db.$transaction;
            try {
                await setupShortGrant(ending, new Date(now + 30_000), { machine: true });
                const grant = await setupShortGrant(fixture, new Date(now + 90_000), { endpointUrl: "https://events.example/mcp" });
                // Let a fresh worker arm the shared deadline with both grants already stored.
                await restart();
                await armed(now + 30_000);
                Reflect.set(db, "$transaction", new Proxy(transaction, { async apply(target, receiver, args) {
                    // Renewal can open a PostgreSQL credential snapshot before the notice writes.
                    if (args[1]?.isolationLevel === "RepeatableRead") {
                        return Reflect.apply(target, receiver, args);
                    }
                    Reflect.set(db, "$transaction", transaction);
                    failed.resolve();
                    throw new Error("database busy");
                } }));
                await advance(now + 30_000);
                await vi.waitFor(async () => {
                    expect(calls).toHaveLength(1);
                    expect((await readGrant(grant.endpointId))?.expiresAt).toBe(new Date(calls[0]! + 300_000).toISOString());
                });
                await armed(calls[0]! + 240_000);
            } finally {
                Reflect.set(db, "$transaction", transaction);
                failed.resolve();
                fetch.mockRestore();
                await db.automation.update({ where: { id: ending.automation.id }, data: { enabled: false } });
            }
        });
    });

    it("deadline worker forwards Machine-only grants and shows termination for the disconnected computer", async () => {
        const asked: Array<{ endpointId: string; at: number }> = [];
        let onlineMachineId: string;
        const forward: ForwardManagedPluginWebhookOperation = async ({ target, operation }) => {
            asked.push({ endpointId: operation.endpointId, at: Date.now() });
            return target.machineId === onlineMachineId
                ? { kind: "subscribedSep3415", subscription: { id: "machine-renewed", refreshBefore: new Date(Date.now() + 300_000).toISOString() }, requiresMachineOnlySecret: true }
                : { kind: "unavailable", code: "target_unavailable" };
        };
        await withShortGrantScheduleWorker(async ({ fixture, advance, now, armed }) => {
            onlineMachineId = fixture.machineId;
            const offline = await seedOfflineAutomationTriggerFixture();
            const hourly = await seedOfflineAutomationTriggerFixture(null, fixture.account);
            try {
                const expiry = new Date(now + 300_000);
                const a = await setupShortGrant(fixture, expiry, { machine: true });
                const b = await setupShortGrant(offline, expiry, { machine: true });
                // Due for the hourly pass, on the same computer. The short pass leaves it alone.
                await setupShortGrant({ ...hourly, machineId: fixture.machineId }, new Date(now + 3_600_000), { machine: true });
                await armed(now + 240_000);
                await advance(now + 240_000);
                await vi.waitFor(async () => {
                    expect(asked.map(call => call.endpointId).sort()).toEqual([a.endpointId, b.endpointId].sort());
                    expect((await readGrant(a.endpointId))?.subscriptionId).toBe("machine-renewed");
                });
                expect(asked.every(call => call.at < expiry.getTime())).toBe(true);
                await advance(now + 300_001);
                await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
                    expect(await readWebhookTriggerFromAutomationList(app, fixture)).not.toHaveProperty("webhookDeliveryAttention");
                    expect(await readWebhookTriggerFromAutomationList(app, offline)).toHaveProperty("webhookDeliveryAttention", "terminated");
                });
            } finally {
                await db.automation.updateMany({ where: { id: { in: [offline.automation.id, hourly.automation.id] } }, data: { enabled: false } });
            }
        }, { forward });
    });

    it("deadline worker does not loop when the provider shortens a renewed grant to the lead", async () => {
        await withShortGrantScheduleWorker(async ({ fixture, advance, now, armed }) => {
            const calls: number[] = [];
            const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
                calls.push(Date.now());
                const request = JSON.parse(String(init?.body)) as { id: string };
                return Response.json({ jsonrpc: "2.0", id: request.id, result: {
                    resultType: "complete", id: "one-minute-grant", refreshBefore: new Date(Date.now() + 60_000).toISOString(),
                } });
            });
            try {
                const grant = await setupShortGrant(fixture, new Date(now + 300_000), { endpointUrl: "https://events.example/mcp" });
                await armed(now + 240_000);
                await advance(now + 240_000);
                await vi.waitFor(async () => {
                    expect(calls).toHaveLength(1);
                    expect((await readGrant(grant.endpointId))?.subscriptionId).toBe("one-minute-grant");
                });
                const cron = await seedDeadlineCron(fixture.automation.id, new Date(calls[0]! + 10_000));
                emitAutomationScheduleWake();
                await armed(calls[0]! + 10_000);
                await advance(calls[0]! + 10_000);
                await vi.waitFor(async () => expect(await db.automationRun.count({ where: { triggerId: cron.id } })).toBe(1));
                await advance(calls[0]! + 60_001);
                expect(calls).toHaveLength(1);
            } finally {
                fetch.mockRestore();
            }
        });
    });

    it("honors OQ-MCP-3 TTL renewal policy (Home sweep only when no Machine-only secret is required)", () => {
        const now = new Date("2026-12-06T12:00:00.000Z");
        const soon = new Date(now.getTime() + 5 * 60_000).toISOString();
        const farFuture = new Date(now.getTime() + 48 * 60 * 60_000).toISOString();

        expect(
            evaluateSep3415WebhookSubscriptionRenewalV1({
                subscriptionId: "sub_1",
                expiresAt: undefined,
                requiresMachineOnlySecret: false,
                targetMachineId: null,
                now,
            }),
        ).toEqual({ kind: "fresh" });

        expect(
            evaluateSep3415WebhookSubscriptionRenewalV1({
                subscriptionId: "sub_1",
                expiresAt: farFuture,
                requiresMachineOnlySecret: false,
                targetMachineId: null,
                now,
            }),
        ).toEqual({ kind: "fresh" });

        expect(
            evaluateSep3415WebhookSubscriptionRenewalV1({
                subscriptionId: "sub_home",
                expiresAt: soon,
                requiresMachineOnlySecret: false,
                targetMachineId: null,
                now,
            }),
        ).toEqual({
            kind: "renewOnHomeSweep",
            subscriptionId: "sub_home",
            expiresAt: soon,
        });

        expect(
            evaluateSep3415WebhookSubscriptionRenewalV1({
                subscriptionId: "sub_machine_secret",
                expiresAt: soon,
                requiresMachineOnlySecret: true,
                targetMachineId: null,
                now,
            }),
        ).toEqual({
            kind: "warnAndRenewOnNextMachineOnline",
            subscriptionId: "sub_machine_secret",
            expiresAt: soon,
            warningCode: "mcp_webhook_subscription_expiring_machine_required",
        });
    });

    it("admits an MCP webhook event into one Run with the same occurrence identity as Machine delivery", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture(null, undefined, undefined, "skip_duplicate");
        const reader = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const artifact = await db.artifact.create({ data: {
            id: randomUUID(),
            accountId: fixture.account.id,
            header: Buffer.from(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }), "base64"),
            body: Buffer.from(encodePlainArtifactStoredContent({}), "base64"),
            dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64"),
        } });
        await db.artifactGrant.create({ data: {
            artifactId: artifact.id,
            accountId: reader.id,
            principalKind: "account",
            accessLevel: "view",
            createdByAccountId: fixture.account.id,
        } });
        await db.automation.update({ where: { id: fixture.automation.id }, data: { workflowDefinitionId: artifact.id } });
        const other = await seedOfflineAutomationTriggerFixture(null, fixture.account);
        const sourceIdentity = buildSep3415EventSourceIdentityV1({
            serverId: "linear-server",
            eventName: "issues.opened",
            inputArgs: { team: "ENG" },
        });
        const opaqueRouteId = `opaque_sep3415_${randomUUID()}`;
        const endpointId = formatPluginWebhookEndpointIdV1(randomBytes(16));
        const route = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId,
                routingKind: "accountEndpoint",
                verifierKind: "standard_webhooks_v1",
                enabled: true,
                policyVersion: 1,
            },
            select: { id: true },
        });
        await db.pluginWebhookEndpoint.create({
            data: {
                id: endpointId,
                accountId: fixture.account.id,
                pluginId: "happier.mcp.events",
                webhookContributionId: "sep3415-standard-webhook",
                handlerActionId: "happier.mcp.events/ingest",
                sourceInstanceId: sourceIdentity,
                setupKind: "accountEndpointV1",
                routeId: route.id,
                routingKind: "accountEndpoint",
                routingPolicy: { sep3415Subscription: {
                    v: 1, subscriptionId: "sub_signed_route", eventName: "issues.opened",
                    callbackUrl: `https://home.happier.example/v1/plugins/webhooks/${opaqueRouteId}`,
                    requiresMachineOnlySecret: false,
                } },
                enabled: true,
                revision: 1,
                targetMachineId: fixture.machineId,
                targetMachineInstallationId: `inst_${randomUUID()}`,
                targetMaterializationId: `mat_${randomUUID()}`,
                targetPluginVersion: "1.0.0",
            },
        });
        await db.pluginWebhookRoute.update({
            where: { id: route.id },
            data: { accountEndpointId: endpointId },
        });
        await createInitialPluginWebhookCredentialV1({
            routeId: route.id,
            credentialVersionId: `cred_${randomUUID()}`,
            secret: SIGNING_SECRET,
        });
        await db.automationTrigger.update({
            where: { id: fixture.triggerId },
            data: { webhookEndpointId: endpointId },
        });

        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerPluginWebhookIngressRoute(app as never, {
            env: {
                HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
                HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            } as NodeJS.ProcessEnv,
            processAdmission: createPluginWebhookProcessAdmissionV1({
                maxRequests: 4,
                maxWorkingBytes: chargePluginWebhookWorkingBytesV1(4_096),
            }),
            distributedAdmission: { acquire: async () => ({ ok: true as const, release: async () => {} }) },
        });
        await app.ready();

        try {
            const webhookTimestamp = String(Math.floor(Date.now() / 1_000));
            const event = {
                eventId: "evt_http_route_001",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: { issueId: "ENG-777", title: "Public route SEP-3415 ingress" },
                cursor: "cur_http_1",
            };
            const rawBody = Buffer.from(JSON.stringify(event));
            const endpoint = await resolveActivePluginWebhookEndpointV1({ routeId: route.id, routingKind: "accountEndpoint" });
            if (!endpoint) throw new Error("Expected the verified endpoint to resolve");
            const { endpointId: _endpointId, ...missingEndpoint } = endpoint;
            await expect(admitVerifiedSep3415WebhookEndpointV1({
                // Exercise malformed verified ingress without an endpoint or a cursor write.
                endpoint: missingEndpoint as typeof endpoint,
                rawBody: Buffer.from(JSON.stringify({ ...event, cursor: undefined })),
            })).resolves.toEqual({ kind: "rejected", statusCode: 404, code: "not_found" });
            await expect(db.automationRun.count({ where: { accountId: fixture.account.id } })).resolves.toBe(0);

            const postSigned = async (webhookId: string, body: Buffer = rawBody, overrideSig?: string, timestamp = webhookTimestamp) =>
                await app.inject({
                    method: "POST",
                    url: `/v1/plugins/webhooks/${opaqueRouteId}`,
                    headers: {
                        "content-type": "application/json",
                        "content-length": String(body.byteLength),
                        "Webhook-Id": webhookId,
                        "Webhook-Timestamp": timestamp,
                        "Webhook-Signature": overrideSig ?? signStandardWebhook({ webhookId, webhookTimestamp: timestamp, rawBody: body }),
                    },
                    payload: body,
                });

            // 1. Invalid signature is rejected with 401 and 0 runs admitted.
            const badSigRes = await postSigned("msg_http_bad", rawBody, "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
            expect(badSigRes.statusCode).toBe(401);
            expect((await postSigned("msg_http_stale", rawBody, undefined, String(Number(webhookTimestamp) - 301))).statusCode).toBe(401);
            expect(await db.automationRun.findMany({ where: { automationId: fixture.automation.id } })).toHaveLength(0);

            // The same payload can carry a different event name on this signed callback.
            const adjacent = Buffer.from(JSON.stringify({ ...event, name: "issues.closed", cursor: "wrong-name-cursor" }));
            const adjacentResponse = await postSigned("msg_adjacent_event_name", adjacent);
            await expect(db.automationRun.count({ where: { automationId: fixture.automation.id } })).resolves.toBe(0);
            await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({
                where: { id: endpointId }, select: { routingPolicy: true },
            })).resolves.not.toHaveProperty("routingPolicy.sep3415ReplayCursor");
            expect(adjacentResponse.statusCode).toBe(400);

            // 2. Valid signed SEP-3415 event admits 1 AutomationRun even with the Machine offline.
            const firstRes = await postSigned("msg_http_1");
            expect(firstRes.statusCode).toBe(202);
            const runsAfterFirst = await db.automationRun.findMany({ where: { automationId: fixture.automation.id } });
            expect(runsAfterFirst).toHaveLength(1);
            await expect(db.automationRun.count({ where: { automationId: other.automation.id } })).resolves.toBe(0);
            const storedEvidence = JSON.parse(runsAfterFirst[0]!.triggerEvidenceEnvelope!);
            expect(McpUntrustedExternalEventEnvelopeV1Schema.parse(storedEvidence.v.payload)).toEqual({
                ...event,
                trust: "untrustedExternalEvent",
                sourceIdentity,
                receivedAtMs: expect.any(Number),
            });
            expect(storedEvidence.v.occurrenceId).toBe(buildSep3415EventDedupeKeyV1(sourceIdentity, "evt_http_route_001"));

            // 3. Replaying the same event (both same webhook-id and a new webhook-id with same eventId)
            // returns 202 and converges idempotently with 0 new runs.
            const replaySameId = await postSigned("msg_http_1");
            expect(replaySameId.statusCode).toBe(202);
            const replayNewWebhookId = await postSigned("msg_http_1_retry");
            expect(replayNewWebhookId.statusCode).toBe(202);
            const deliveryFromAnotherCheckpoint = Buffer.from(JSON.stringify({ ...event, cursor: "alternate-cursor" }));
            expect((await postSigned("msg_http_1_retry_at_new_cursor", deliveryFromAnotherCheckpoint)).statusCode).toBe(202);
            const conflictingProviderEvent = Buffer.from(JSON.stringify({ ...event, cursor: "unadmitted-cursor", data: { issueId: "OTHER" } }));
            expect((await postSigned("msg_http_1_retry_with_different_event", conflictingProviderEvent)).statusCode).toBe(503);
            const runsAfterReplays = await db.automationRun.findMany({ where: { automationId: fixture.automation.id } });
            expect(runsAfterReplays.map(({ id }) => id)).toEqual([runsAfterFirst[0]!.id]);
            await expect(db.automationTriggerDisposition.findMany({
                where: { automationId: fixture.automation.id },
                select: { triggerId: true, runId: true, disposition: true },
            })).resolves.toEqual([{ triggerId: fixture.triggerId, runId: runsAfterFirst[0]!.id, disposition: null }]);
            const checkpoint = await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpointId }, select: { routingPolicy: true } });
            expect(checkpoint.routingPolicy).toHaveProperty("sep3415ReplayCursor", "alternate-cursor");

            // 4. Malformed SEP-3415 event body returns 400 with 0 new runs.
            const badBody = Buffer.from(JSON.stringify({ notAnEvent: true }), "utf8");
            const badBodyRes = await postSigned("msg_http_bad_body", badBody);
            expect(badBodyRes.statusCode).toBe(400);
            expect(await db.automationRun.findMany({ where: { automationId: fixture.automation.id } })).toHaveLength(1);

            // A signed delivery coalesced during an active Run keeps that result after the Run ends.
            const nextEvent = Buffer.from(JSON.stringify({ ...event, eventId: "evt_http_route_002", cursor: "cur_http_2" }));
            expect((await postSigned("msg_http_2", nextEvent)).statusCode).toBe(202);
            await expect(db.automationRun.count({ where: { automationId: fixture.automation.id } })).resolves.toBe(1);
            await db.automationRun.update({ where: { id: runsAfterFirst[0]!.id }, data: { state: "succeeded", finishedAt: new Date() } });
            expect((await postSigned("msg_http_2", nextEvent)).statusCode).toBe(202);
            await expect(db.automationRun.count({ where: { automationId: fixture.automation.id } })).resolves.toBe(1);
            const { revision } = await db.automationTrigger.findUniqueOrThrow({
                where: { id: fixture.triggerId }, select: { revision: true },
            });
            const reference = { automationId: fixture.automation.id, triggerId: fixture.triggerId, triggerRevision: revision };
            // Exercise the Home boundary for an authenticated answer alongside the real ordinary admission path.
            for (const body of [rawBody, nextEvent]) {
                await expect(admitVerifiedSep3415WebhookEndpointV1({
                    endpoint, rawBody: body, brokerTriggers: [], brokerFilterRejectedTriggers: [reference],
                })).resolves.toEqual({ kind: "receiptAccepted" });
            }
            const freshEvent = Buffer.from(JSON.stringify({ ...event, eventId: "evt_http_route_003", cursor: "cur_http_3" }));
            await expect(admitVerifiedSep3415WebhookEndpointV1({
                endpoint, rawBody: freshEvent, brokerTriggers: [reference], brokerFilterRejectedTriggers: [reference],
            })).resolves.toMatchObject({ kind: "accepted" });
            await expect(db.automationRun.count({ where: { automationId: fixture.automation.id } })).resolves.toBe(2);
            await expect(db.automationTriggerDisposition.count({
                where: { triggerId: fixture.triggerId, disposition: "filter_rejected" },
            })).resolves.toBe(0);
            await expect(db.automationRun.count({ where: { automationId: other.automation.id } })).resolves.toBe(0);
        } finally {
            await app.close();
        }
    });

    it("asks for an event again while one of its matching Workflows waits for a free Run place", async () => {
        const critical: AutomationEventFilterV1 = { v: 1, all: [{ field: "/data/severity", op: "eq", value: "critical" }] };
        // Automation ids grow with creation, so a Workflow that filters the event out stands before and after the two that match.
        const threshold = Date.parse("2026-12-30T12:00:00Z");
        const filteredBefore = await seedOfflineAutomationTriggerFixture({
            v: 1, all: [{ field: "/receivedAtMs", op: "gte", value: threshold }],
        });
        const first = await seedOfflineAutomationTriggerFixture(null, filteredBefore.account);
        const second = await seedOfflineAutomationTriggerFixture(null, filteredBefore.account);
        const filteredAfter = await seedOfflineAutomationTriggerFixture(critical, filteredBefore.account);
        const accountId = filteredBefore.account.id;
        const sourceIdentity = buildSep3415EventSourceIdentityV1({ serverId: "linear-server", eventName: "issues.opened" });
        const endpointId = formatPluginWebhookEndpointIdV1(randomBytes(16));
        const route = await db.pluginWebhookRoute.create({
            data: { opaqueRouteId: `opaque_sep3415_${randomUUID()}`, routingKind: "accountEndpoint",
                verifierKind: "standard_webhooks_v1", enabled: true, policyVersion: 1 },
            select: { id: true, opaqueRouteId: true },
        });
        await db.pluginWebhookEndpoint.create({
            data: {
                id: endpointId, accountId, pluginId: "happier.mcp.events", webhookContributionId: "sep3415-standard-webhook",
                handlerActionId: "happier.mcp.events/ingest", sourceInstanceId: sourceIdentity, setupKind: "accountEndpointV1",
                routeId: route.id, routingKind: "accountEndpoint",
                routingPolicy: { sep3415Subscription: {
                    v: 1, subscriptionId: "sub_free_place", eventName: "issues.opened",
                    callbackUrl: `https://home.happier.example/v1/plugins/webhooks/${route.opaqueRouteId}`,
                    requiresMachineOnlySecret: false,
                } },
                enabled: true, revision: 1, targetMachineId: first.machineId,
                targetMachineInstallationId: `inst_${randomUUID()}`, targetMaterializationId: `mat_${randomUUID()}`,
                targetPluginVersion: "1.0.0",
            },
        });
        await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { accountEndpointId: endpointId } });
        await createInitialPluginWebhookCredentialV1({
            routeId: route.id, credentialVersionId: `cred_${randomUUID()}`, secret: SIGNING_SECRET,
        });
        await db.automationTrigger.updateMany({
            where: { id: { in: [filteredBefore, first, second, filteredAfter].map(({ triggerId }) => triggerId) } },
            data: { webhookEndpointId: endpointId },
        });
        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        registerPluginWebhookIngressRoute(app as never, {
            env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" } as NodeJS.ProcessEnv,
            processAdmission: createPluginWebhookProcessAdmissionV1({
                maxRequests: 4, maxWorkingBytes: chargePluginWebhookWorkingBytesV1(4_096),
            }),
            distributedAdmission: { acquire: async () => ({ ok: true as const, release: async () => {} }) },
        });
        await app.ready();
        const post = async (body: Buffer) => {
            const webhookId = `msg_${randomUUID()}`;
            const webhookTimestamp = String(Math.floor(Date.now() / 1_000));
            return await app.inject({
                method: "POST", url: `/v1/plugins/webhooks/${route.opaqueRouteId}`,
                headers: {
                    "content-type": "application/json", "content-length": String(body.byteLength), "webhook-id": webhookId,
                    "webhook-timestamp": webhookTimestamp,
                    "webhook-signature": signStandardWebhook({ webhookId, webhookTimestamp, rawBody: body }),
                },
                payload: body,
            });
        };
        const eventBody = (id: string) => Buffer.from(JSON.stringify({ eventId: `evt_${id}`, name: "issues.opened",
            timestamp: new Date().toISOString(), data: { severity: "low" }, cursor: `cursor_${id}` }));
        const readCursor = async () => (await db.pluginWebhookEndpoint.findUniqueOrThrow({
            where: { id: endpointId }, select: { routingPolicy: true },
        })).routingPolicy;
        const readRuns = async () => await db.automationRun.findMany({ where: { accountId }, select: { id: true, automationId: true } });
        const savedPlansConfig = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(threshold - 1_000);
        try {
            // The Free plan runs three at once. The earlier event starts two and leaves one place.
            expect((await post(eventBody("earlier"))).statusCode).toBe(202);
            const earlierRuns = await readRuns();
            expect(earlierRuns).toHaveLength(2);

            const contested = eventBody("contested");
            const refused = await post(contested);
            expect(refused.statusCode, refused.body).toBe(429);
            await expect(readCursor()).resolves.toHaveProperty("sep3415ReplayCursor", "cursor_earlier");
            const afterRefusal = await readRuns();
            expect(afterRefusal).toHaveLength(3);
            const started = afterRefusal.find(({ id }) => !earlierRuns.some(run => run.id === id))!;

            await db.automationRun.updateMany({
                where: { id: { in: earlierRuns.map(({ id }) => id) } }, data: { state: "succeeded", finishedAt: new Date() },
            });
            vi.setSystemTime(threshold + 1_000);
            const repeated = await post(contested);
            expect(repeated.statusCode, repeated.body).toBe(202);
            await expect(readCursor()).resolves.toHaveProperty("sep3415ReplayCursor", "cursor_contested");
            const contestedRuns = (await readRuns()).filter(({ id }) => !earlierRuns.some(run => run.id === id));
            expect(contestedRuns).toHaveLength(2);
            expect(contestedRuns).toContainEqual(started);
            expect(new Set(contestedRuns.map(({ automationId }) => automationId)))
                .toEqual(new Set([first.automation.id, second.automation.id]));

            for (const fixture of [filteredBefore, filteredAfter]) {
                const history = await app.inject({
                    method: "GET",
                    url: `/v3/automations/${fixture.automation.id}/runs`,
                    headers: { "x-test-user-id": accountId },
                });
                expect(history.statusCode, history.body).toBe(200);
                const { runs, dispositions } = AutomationV3RunListResponseSchema.parse(history.json());
                expect(runs).toEqual([]);
                expect(dispositions?.map(entry => entry.disposition)).toEqual(["filter_rejected", "filter_rejected"]);
            }
        } finally {
            vi.useRealTimers();
            if (savedPlansConfig === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = savedPlansConfig;
            await app.close();
        }
    });

    it("MCP-R3: records filter rejection in Trigger History without waking a Machine or queuing a Run", async () => {
        const seedHttpEndpoint = async (opts: Readonly<{
            encryptionMode?: "plain" | "e2ee";
            definitionEnvelope?: string | null;
            definitionOverrides?: Record<string, unknown>;
            observationStartsAt?: Date;
            sourceIdentity?: string;
        }> = {}) => {
            const account = await db.account.create({
                data: { ...createSignedAccountContentBinding(), encryptionMode: opts.encryptionMode ?? "plain" },
            });
            const machineId = randomUUID();
            await db.machine.create({
                data: {
                    id: machineId,
                    accountId: account.id,
                    metadata: "{}",
                    active: false,
                    lastActiveAt: new Date("2026-12-01T00:00:00.000Z"),
                },
            });
            const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
                v: 2,
                templateVersion: 1,
                triggerEvidence: null,
                workflow: {
                    t: "plain",
                    v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } },
                },
            });
            if (recipe.kind !== "available") throw new Error("workflow_recipe_invalid");
            const automation = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: "SEP-3415 Canonical Admission Test",
                    enabled: true,
                    templateCiphertext: recipe.serialized,
                    templateVersion: 1,
                    workflowDefinitionId: "builtin:keep-going",
                },
            });
            await db.automationAssignment.create({
                data: { automationId: automation.id, machineId, enabled: true },
            });
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
            const eventRef = { pluginId: "happier.mcp.events", localId: "mcp-event" };
            const sourceIdentity = opts.sourceIdentity ?? buildSep3415EventSourceIdentityV1({
                serverId: "linear-server",
                eventName: "issues.opened",
            });
            const opaqueRouteId = `opaque_sep3415_r3_${randomUUID()}`;
            const endpointId = formatPluginWebhookEndpointIdV1(randomBytes(16));
            const route = await db.pluginWebhookRoute.create({
                data: {
                    opaqueRouteId,
                    routingKind: "accountEndpoint",
                    verifierKind: "standard_webhooks_v1",
                    enabled: true,
                    policyVersion: 1,
                },
                select: { id: true },
            });
            await db.pluginWebhookEndpoint.create({
                data: {
                    id: endpointId,
                    accountId: account.id,
                    pluginId: "happier.mcp.events",
                    webhookContributionId: "sep3415-standard-webhook",
                    handlerActionId: "happier.mcp.events/ingest",
                    sourceInstanceId: sourceIdentity,
                    setupKind: "accountEndpointV1",
                    routeId: route.id,
                    routingKind: "accountEndpoint",
                    enabled: true,
                    revision: 1,
                    targetMachineId: machineId,
                    targetMachineInstallationId: `inst_${randomUUID()}`,
                    targetMaterializationId: `mat_${randomUUID()}`,
                    targetPluginVersion: "1.0.0",
                },
            });
            await db.pluginWebhookRoute.update({
                where: { id: route.id },
                data: { accountEndpointId: endpointId },
            });
            await createInitialPluginWebhookCredentialV1({
                routeId: route.id,
                credentialVersionId: `cred_${randomUUID()}`,
                secret: SIGNING_SECRET,
            });
            const definitionEnvelope = opts.definitionEnvelope !== undefined
                ? opts.definitionEnvelope
                : JSON.stringify(
                    sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: "plain",
                        binding: {
                            v: 1,
                            automationId: automation.id,
                            triggerId,
                            triggerRevision: 1,
                            triggerKind: "pluginEvent",
                            eventRef,
                            sourceSelectorId,
                        },
                        definition: {
                            v: 1,
                            sourceInstanceId: sourceIdentity,
                            sourceConfig: { serverId: "linear-server", event: "issues.opened" },
                            displayLabel: "MCP event",
                            filter: null,
                            maximumObservationAgeMs: null,
                            ...opts.definitionOverrides,
                        } as never,
                    }),
                );
            await db.automationTrigger.create({
                data: {
                    id: triggerId,
                    automationId: automation.id,
                    kind: "pluginEvent",
                    enabled: true,
                    revision: 1,
                    eventPluginId: eventRef.pluginId,
                    eventLocalId: eventRef.localId,
                    sourceSelectorId,
                    sourceContractVersion: 1,
                    observationTransport: "durablePush",
                    webhookEndpointId: endpointId,
                    observationStartsAt: opts.observationStartsAt ?? new Date("2026-12-01T00:00:00.000Z"),
                    definitionEnvelope,
                },
            });
            return { account, automation, triggerId, opaqueRouteId, endpointId, sourceIdentity, machineId };
        };

        const app = createAuthenticatedTestApp();
        let onlineController: { accountId: string; machineId: string } | undefined;
        app.decorate("machineDaemonPresence", { in: () => ({ fetchSockets: async () => onlineController
            ? [{ data: { clientType: "machine-scoped", userId: onlineController.accountId, machineId: onlineController.machineId } }]
            : [] }) } as typeof app.machineDaemonPresence);
        registerAutomationV3Routes(app);
        registerPluginWebhookIngressRoute(app as never, {
            env: {
                HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
                HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            } as NodeJS.ProcessEnv,
            processAdmission: createPluginWebhookProcessAdmissionV1({
                maxRequests: 16,
                maxWorkingBytes: chargePluginWebhookWorkingBytesV1(16_384),
            }),
            distributedAdmission: { acquire: async () => ({ ok: true as const, release: async () => {} }) },
        });
        await app.ready();

        const postEvent = async (opaqueRouteId: string, event: Record<string, unknown>, webhookId = `msg_${randomUUID()}`) => {
            const nowSec = String(Math.floor(Date.now() / 1_000));
            const rawBody = Buffer.from(JSON.stringify(event), "utf8");
            return await app.inject({
                method: "POST",
                url: `/v1/plugins/webhooks/${opaqueRouteId}`,
                headers: {
                    "content-type": "application/json",
                    "content-length": String(rawBody.byteLength),
                    "webhook-id": webhookId,
                    "webhook-timestamp": nowSec,
                    "webhook-signature": signStandardWebhook({ webhookId, webhookTimestamp: nowSec, rawBody }),
                },
                payload: rawBody,
            });
        };

        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");
        const threshold = Date.parse("2026-12-30T12:00:00Z");
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(threshold - 1_000);
        try {
            const filterFixture = await seedHttpEndpoint({
                definitionOverrides: {
                    filter: { v: 1, all: [{ field: "/receivedAtMs", op: "gte", value: threshold }] },
                },
            });
            const event = {
                eventId: "evt_filter_reject",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: { severity: "low" },
            };
            const rejected = await postEvent(filterFixture.opaqueRouteId, event, "filter-delivery");
            expect(rejected.statusCode, rejected.body).toBe(202);
            const readHistory = () => app.inject({
                method: "GET", url: `/v3/automations/${filterFixture.automation.id}/runs`,
                headers: { "x-test-user-id": filterFixture.account.id },
            });
            const response = await readHistory();
            expect(response.statusCode, response.body).toBe(200);
            const { runs, dispositions } = AutomationV3RunListResponseSchema.parse(response.json());
            expect(runs).toEqual([]);
            expect(dispositions).toEqual([expect.objectContaining({
                triggerId: filterFixture.triggerId, disposition: "filter_rejected",
                reasonCode: "filtered", filterRuleIndex: 0, contentLocked: false,
            })]);
            const machineWakes = () => emitUpdate.mock.calls.filter(([update]) => update.userId === filterFixture.account.id
                && update.recipientFilter?.type === "machine-only");
            expect(machineWakes()).toEqual([]);

            vi.setSystemTime(threshold + 1_000);
            const replay = await postEvent(filterFixture.opaqueRouteId, event, "filter-redelivery");
            expect(replay.statusCode, replay.body).toBe(202);
            expect(machineWakes()).toEqual([]);
            const afterReplay = await readHistory();
            expect(afterReplay.statusCode, afterReplay.body).toBe(200);
            expect(AutomationV3RunListResponseSchema.parse(afterReplay.json())).toMatchObject({ runs: [], dispositions });

            const matchResponse = await postEvent(filterFixture.opaqueRouteId, { ...event, eventId: "evt_filter_match" });
            expect(matchResponse.statusCode, matchResponse.body).toBe(202);
            expect(await db.automationRun.count({ where: { automationId: filterFixture.automation.id, state: "queued" } })).toBe(1);
            vi.useRealTimers();

            // 2. overlapPolicy skip_duplicate -> 2nd distinct event while 1st run is active admits 0 new runs
            const overlapFixture = await seedHttpEndpoint({
                definitionOverrides: { overlapPolicy: "skip_duplicate" },
            });
            await postEvent(overlapFixture.opaqueRouteId, {
                eventId: "evt_overlap_1",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: {},
            });
            expect(await db.automationRun.findMany({ where: { automationId: overlapFixture.automation.id } })).toHaveLength(1);
            const acceptedOverlap = { eventId: "evt_overlap_2", name: "issues.opened", timestamp: new Date().toISOString(), data: {} };
            expect((await postEvent(overlapFixture.opaqueRouteId, acceptedOverlap)).statusCode).toBe(202);
            expect(await db.automationRun.count({ where: { automationId: overlapFixture.automation.id } })).toBe(1);
            await db.automationRun.updateMany({
                where: { automationId: overlapFixture.automation.id }, data: { state: "succeeded", finishedAt: new Date() },
            });
            expect((await postEvent(overlapFixture.opaqueRouteId, acceptedOverlap)).statusCode).toBe(202);
            expect(await db.automationRun.count({ where: { automationId: overlapFixture.automation.id } })).toBe(1);
            expect((await postEvent(overlapFixture.opaqueRouteId, { ...acceptedOverlap, eventId: "evt_overlap_3" })).statusCode).toBe(202);
            expect(await db.automationRun.count({ where: { automationId: overlapFixture.automation.id } })).toBe(2);

            const runningSibling = await seedHttpEndpoint({});
            const poolSibling = await seedOfflineAutomationTriggerFixture(null, runningSibling.account);
            const accountId = runningSibling.account.id;
            const team = await db.team.create({ data: { name: "Webhook controllers" } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId, role: "admin" } });
            const controller = await db.machine.create({ data: {
                id: randomUUID(), accountId, metadata: encodePlainMachineStoredContent({}),
                dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                installationId: randomUUID(), installationMlDsa65PublicKey: Uint8Array.from(installationKeyPairFixture().publicKey),
            } });
            const poolId = randomUUID();
            await db.machinePool.create({ data: {
                id: poolId, accountId, teamId: team.id, name: storedPlainPrivateLabel("Webhook controllers"),
                members: { create: { machineId: controller.id, priorityTier: 0 } },
            } });
            const preset = await db.managedMachinePreset.create({ data: {
                homeId: SERVER_IDENTITY_ID, teamId: team.id, teamAcquireDelegated: true, name: "Pool",
                launch: { contentEncryptionMode: "plain", content: { t: "plain", v: { v: 1, name: "Pool",
                    launch: { provider: { pluginId: "fixture.machine", localId: "sandbox" },
                        schemaVersion: 1, name: "Pool", choices: {} },
                } }, recipients: [], controllerPoolId: poolId },
            } });
            const presetRecipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
                ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Run on the controller" }),
                presetTarget: { homeId: SERVER_IDENTITY_ID, presetId: preset.id },
            });
            if (presetRecipe.kind !== "available") throw new Error("Expected a Workflow with a direct Preset");
            await db.automation.update({ where: { id: poolSibling.automation.id }, data: {
                templateCiphertext: presetRecipe.serialized, targetType: null,
            } });
            await db.automationTrigger.update({ where: { id: poolSibling.triggerId }, data: { webhookEndpointId: runningSibling.endpointId } });
            const poolEvent = { eventId: "evt_waiting_for_controller", name: "issues.opened", timestamp: new Date().toISOString(), data: {} };
            const readPoolRuns = () => db.automationRun.findMany({ where: { accountId },
                select: { id: true, automationId: true, admittedPresetPlacement: true },
            });
            const offlineController = await postEvent(runningSibling.opaqueRouteId, poolEvent);
            const runsWhileOffline = await readPoolRuns();
            expect(runsWhileOffline).toEqual([expect.objectContaining({ automationId: runningSibling.automation.id })]);
            expect(offlineController.statusCode, offlineController.body).toBe(503);

            onlineController = { accountId, machineId: controller.id };
            const onlineRetry = await postEvent(runningSibling.opaqueRouteId, poolEvent);
            expect(onlineRetry.statusCode, onlineRetry.body).toBe(202);
            expect(await readPoolRuns()).toEqual(expect.arrayContaining([
                ...runsWhileOffline,
                expect.objectContaining({ automationId: poolSibling.automation.id, admittedPresetPlacement: expect.objectContaining({
                    kind: "controller", presetId: preset.id, controllerMachineId: controller.id,
                }) }),
            ]));
            expect(await readPoolRuns()).toHaveLength(2);

            // 3. Malformed definitionEnvelope fails closed (temporarilyUnavailable -> HTTP 503, not 202)
            const malformedFixture = await seedHttpEndpoint({
                definitionEnvelope: "{not valid json",
            });
            const malformedRes = await postEvent(malformedFixture.opaqueRouteId, {
                eventId: "evt_malformed_def",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: {},
            });
            expect(malformedRes.statusCode).toBe(503);
            expect(await db.automationRun.findMany({ where: { automationId: malformedFixture.automation.id } })).toHaveLength(0);

            const issueAssignmentName = "issues.assigned";
            const missedIssue = await seedHttpEndpoint({
                sourceIdentity: buildSep3415EventSourceIdentityV1({ serverId: "linear-server", eventName: issueAssignmentName }),
                definitionOverrides: { sourceConfig: { serverId: "linear-server", event: issueAssignmentName } },
            });
            await db.automationAssignment.updateMany({
                where: { automationId: missedIssue.automation.id }, data: { enabled: false },
            });
            const entryRef = {
                source: { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, localId: "test-issues" },
                kindId: "work-item", collisionScope: "test-workspace", entryId: "test-issue",
            };
            const issueEvent = await postEvent(missedIssue.opaqueRouteId, {
                eventId: "evt_issue_assigned_without_computer",
                name: issueAssignmentName,
                timestamp: new Date().toISOString(),
                data: { reviewTarget: { assignment: true, entryRef }, body: "A private issue body" },
            });
            expect(issueEvent.statusCode, issueEvent.body).toBe(202);
            expect(await db.automationRun.count({ where: { automationId: missedIssue.automation.id } })).toBe(0);
            const [issueMiss] = await db.automationTriggerDisposition.findMany({
                where: { triggerId: missedIssue.triggerId },
                select: { id: true, reasonCode: true, missedIssueEvidenceEnvelope: true },
            });
            expect(issueMiss?.reasonCode).toBe("noEnabledAssignment");
            expect(JSON.parse(issueMiss?.missedIssueEvidenceEnvelope ?? "null")).toEqual({
                t: "plain", v: { entryRef, sourceInstanceId: missedIssue.sourceIdentity },
            });
            if (!issueMiss) throw new Error("Expected the admitted assignment in Trigger History");
            const historyPath = `/v3/automations/${missedIssue.automation.id}`;
            const headers = { "x-test-user-id": missedIssue.account.id };
            const reopenIssue = async () => {
                const response = await app.inject({
                    method: "GET", headers,
                    url: `${historyPath}/trigger-dispositions/${encodeURIComponent(issueMiss.id)}/issue-evidence`,
                });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            await expect(reopenIssue()).resolves.toEqual({
                envelope: { t: "plain", v: { entryRef, sourceInstanceId: missedIssue.sourceIdentity } },
            });
            const convert = async (toMode: "plain" | "e2ee") => {
                const { seq } = await db.account.findUniqueOrThrow({ where: { id: missedIssue.account.id }, select: { seq: true } });
                return await inTx(tx => applyAccountEncryptionTransitionInTx(tx, {
                    accountId: missedIssue.account.id, expectedVersion: seq, toMode, contentKey: { kind: "preserve" },
                }));
            };
            await expect(convert("plain")).resolves.toMatchObject({ mode: "plain" });
            await expect(db.automationTriggerDisposition.findUniqueOrThrow({ where: { id: issueMiss.id } }))
                .resolves.toMatchObject({ reasonCode: "noEnabledAssignment", missedIssueEvidenceEnvelope: issueMiss.missedIssueEvidenceEnvelope });
            await expect(convert("e2ee")).resolves.toMatchObject({ mode: "e2ee" });
            await expect(db.automationTriggerDisposition.findUniqueOrThrow({ where: { id: issueMiss.id } }))
                .resolves.toMatchObject({ reasonCode: "noEnabledAssignment", missedIssueEvidenceEnvelope: null });
            await expect(reopenIssue()).resolves.toEqual({ envelope: null });
            const convertedHistory = await app.inject({ method: "GET", headers, url: `${historyPath}/runs` });
            expect(convertedHistory.statusCode, convertedHistory.body).toBe(200);
            expect(convertedHistory.json().dispositions).toEqual([
                expect.objectContaining({ id: issueMiss.id, reasonCode: "noEnabledAssignment" }),
            ]);

            // 3b. No computer: the event isn't made up for, so it is accepted once and shown in History.
            const noAssignmentFixture = await seedHttpEndpoint({});
            await db.automationAssignment.updateMany({
                where: { automationId: noAssignmentFixture.automation.id },
                data: { enabled: false },
            });
            const noAssignmentRes = await postEvent(noAssignmentFixture.opaqueRouteId, {
                eventId: "evt_no_assignment",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: { reviewTarget: { entryRef } },
            });
            expect(noAssignmentRes.statusCode, noAssignmentRes.body).toBe(202);
            expect(await db.automationRun.findMany({ where: { automationId: noAssignmentFixture.automation.id } })).toHaveLength(0);
            await expect(db.automationTriggerDisposition.findMany({
                where: { triggerId: noAssignmentFixture.triggerId },
                select: { sourceMachineId: true, reasonCode: true, runId: true, missedIssueEvidenceEnvelope: true },
            })).resolves.toEqual([{
                sourceMachineId: noAssignmentFixture.machineId, reasonCode: "noEnabledAssignment", runId: null,
                missedIssueEvidenceEnvelope: null,
            }]);

            // 3c. Beside it, a Workflow that can't be read just now keeps the retry, and starts once when it can.
            const waitingAutomation = await db.automation.create({ data: {
                accountId: noAssignmentFixture.account.id, name: "Waiting sibling", enabled: true,
                templateCiphertext: noAssignmentFixture.automation.templateCiphertext, templateVersion: 1,
                workflowDefinitionId: "builtin:keep-going",
            } });
            await db.automationAssignment.create({ data: {
                automationId: waitingAutomation.id, machineId: noAssignmentFixture.machineId, enabled: true,
            } });
            const { id: _firstTriggerId, ...firstTrigger } = await db.automationTrigger.findUniqueOrThrow({
                where: { id: noAssignmentFixture.triggerId },
            });
            const waitingTriggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const waitingBinding = {
                v: 1 as const, automationId: waitingAutomation.id, triggerId: waitingTriggerId, triggerRevision: 1,
                triggerKind: "pluginEvent" as const, eventRef: { pluginId: "happier.mcp.events", localId: "mcp-event" },
                sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(firstTrigger.sourceSelectorId),
            };
            await db.automationTrigger.create({ data: {
                ...firstTrigger, id: waitingTriggerId, automationId: waitingAutomation.id, definitionEnvelope: "{not valid json",
            } });
            const mixedEvent = { eventId: "evt_mixed", name: "issues.opened", timestamp: new Date().toISOString(), data: {} };
            const runCounts = async () => [
                await db.automationRun.count({ where: { automationId: noAssignmentFixture.automation.id } }),
                await db.automationRun.count({ where: { automationId: waitingAutomation.id } }),
            ];
            expect((await postEvent(noAssignmentFixture.opaqueRouteId, mixedEvent)).statusCode).toBe(503);
            expect(await runCounts()).toEqual([0, 0]);
            await db.automationTrigger.update({ where: { id: waitingTriggerId }, data: {
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: "plain", binding: waitingBinding, definition: {
                        v: 1, sourceInstanceId: noAssignmentFixture.sourceIdentity,
                        sourceConfig: { serverId: "linear-server", event: "issues.opened" },
                        displayLabel: "MCP event", filter: null, maximumObservationAgeMs: null,
                    },
                })),
            } });
            // The first Workflow has a computer again: what it missed stays missed, the next event counts for both.
            await db.automationAssignment.updateMany({
                where: { automationId: noAssignmentFixture.automation.id }, data: { enabled: true },
            });
            for (let attempt = 0; attempt < 2; attempt += 1) {
                const retried = await postEvent(noAssignmentFixture.opaqueRouteId, mixedEvent);
                expect(retried.statusCode, retried.body).toBe(202);
                expect(await runCounts()).toEqual([0, 1]);
            }
            expect(await db.automationTriggerDisposition.count({
                where: { triggerId: noAssignmentFixture.triggerId, reasonCode: "noEnabledAssignment" },
            })).toBe(2);
            expect((await postEvent(noAssignmentFixture.opaqueRouteId, { ...mixedEvent, eventId: "evt_next" })).statusCode).toBe(202);
            expect(await runCounts()).toEqual([1, 2]);


            const waitingReady = await db.automationTrigger.findUniqueOrThrow({ where: { id: waitingTriggerId } });
            await db.automationTrigger.update({
                where: { id: waitingTriggerId },
                data: { definitionEnvelope: "{not valid json" },
            });
            const mixedAdmittedEvent = { ...mixedEvent, eventId: "evt_mixed_admitted" };
            const mixedAdmittedRes = await postEvent(noAssignmentFixture.opaqueRouteId, mixedAdmittedEvent);
            expect(await runCounts()).toEqual([2, 2]);
            expect(mixedAdmittedRes.statusCode, mixedAdmittedRes.body).toBe(503);
            await db.automationTrigger.update({
                where: { id: waitingTriggerId },
                data: { definitionEnvelope: waitingReady.definitionEnvelope },
            });
            const mixedAdmittedRetry = await postEvent(noAssignmentFixture.opaqueRouteId, mixedAdmittedEvent);
            expect(mixedAdmittedRetry.statusCode, mixedAdmittedRetry.body).toBe(202);
            expect(await runCounts()).toEqual([2, 3]);

            await db.automationTrigger.update({
                where: { id: noAssignmentFixture.triggerId },
                data: {
                    definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: "plain",
                        binding: { ...waitingBinding, automationId: noAssignmentFixture.automation.id, triggerId: noAssignmentFixture.triggerId },
                        definition: {
                            v: 1, sourceInstanceId: noAssignmentFixture.sourceIdentity,
                            sourceConfig: { serverId: "linear-server", event: "issues.opened" },
                            displayLabel: "MCP event", filter: null, maximumObservationAgeMs: null, overlapPolicy: "skip_duplicate",
                        },
                    })),
                },
            });
            await db.automationTrigger.update({ where: { id: waitingTriggerId }, data: { definitionEnvelope: "{not valid json" } });
            const mixedOverlapEvent = { ...mixedEvent, eventId: "evt_mixed_overlap" };
            expect((await postEvent(noAssignmentFixture.opaqueRouteId, mixedOverlapEvent)).statusCode).toBe(503);
            expect(await runCounts()).toEqual([2, 3]);
            await db.automationRun.updateMany({
                where: { automationId: noAssignmentFixture.automation.id }, data: { state: "succeeded", finishedAt: new Date() },
            });
            await db.automationTrigger.update({
                where: { id: waitingTriggerId }, data: { definitionEnvelope: waitingReady.definitionEnvelope },
            });
            expect((await postEvent(noAssignmentFixture.opaqueRouteId, mixedOverlapEvent)).statusCode).toBe(202);
            expect(await runCounts()).toEqual([2, 4]);
            expect(await db.automationTriggerDisposition.count({
                where: { triggerId: noAssignmentFixture.triggerId, reasonCode: "overlap_coalesced" },
            })).toBe(1);
            expect((await postEvent(noAssignmentFixture.opaqueRouteId, { ...mixedOverlapEvent, eventId: "evt_after_overlap" })).statusCode).toBe(202);
            expect(await runCounts()).toEqual([3, 5]);

            // 4. E2EE account fails closed (503) -> 0 runs admitted
            const e2eeFixture = await seedHttpEndpoint({
                encryptionMode: "e2ee",
                definitionEnvelope: JSON.stringify({ t: "encrypted", c: "ciphertext" }),
            });
            const e2eeRes = await postEvent(e2eeFixture.opaqueRouteId, {
                eventId: "evt_e2ee",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: {},
            });
            expect(e2eeRes.statusCode).toBe(503);
            expect(await db.automationRun.findMany({ where: { automationId: e2eeFixture.automation.id } })).toHaveLength(0);

            // 5. Freshness (maximumObservationAgeMs) -> stale event admits 0 runs
            const freshnessFixture = await seedHttpEndpoint({
                definitionOverrides: { maximumObservationAgeMs: 60_000 },
            });
            await postEvent(freshnessFixture.opaqueRouteId, {
                eventId: "evt_stale_freshness",
                name: "issues.opened",
                timestamp: new Date(Date.now() - 10 * 60_000).toISOString(),
                data: {},
            });
            expect(await db.automationRun.findMany({ where: { automationId: freshnessFixture.automation.id } })).toHaveLength(0);

            // 6. Mismatched webhookRoutingSourceInstanceId -> 0 runs admitted
            const mismatchFixture = await seedHttpEndpoint({
                definitionOverrides: { webhookRoutingSourceInstanceId: "other:source:instance" },
            });
            await postEvent(mismatchFixture.opaqueRouteId, {
                eventId: "evt_source_mismatch",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: {},
            });
            expect(await db.automationRun.findMany({ where: { automationId: mismatchFixture.automation.id } })).toHaveLength(0);
        } finally {
            vi.useRealTimers();
            emitUpdate.mockRestore();
            await app.close();
        }
    });

    it("MCP-C2/R4: provisions webhook endpoint via setupSep3415WebhookSubscriptionV1, accepts signed POST offline, and runs OQ-MCP-3 TTL renewal sweep", async () => {
        const fixtureHome = await seedOfflineAutomationTriggerFixture();
        const fixtureMachineSecret = await seedOfflineAutomationTriggerFixture();
        const now = new Date("2026-12-09T10:00:00.000Z");
        const soonExpiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
        const extendedExpiresAt = new Date(now.getTime() + 24 * 60 * 60_000).toISOString();

        let capturedSecret = "";
        const homeSub = await setupSep3415WebhookSubscriptionAt(now, {
            accountId: fixtureHome.account.id,
            automationId: fixtureHome.automation.id,
            triggerId: fixtureHome.triggerId,
            triggerRevision: 1,
            serverId: "linear-server",
            eventName: "issues.opened",
            inputArgs: { label: "automation-test-label-".repeat(10) },
            publicBaseUrl: "https://home.happier.example",
            ttlMs: 3_600_000,
            subscribe: async (req) => {
                capturedSecret = req.signingSecret;
                expect(req.callbackUrl).toMatch(/^https:\/\/home\.happier\.example\/v1\/plugins\/webhooks\/opaque_sep3415_/u);
                return { subscription: { id: "sub_home_renew_1", refreshBefore: soonExpiresAt }, requiresMachineOnlySecret: false };
            },
        });
        expect(homeSub.subscriptionId).toBe("sub_home_renew_1");
        const storedSource = await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: homeSub.endpointId }, select: { sourceInstanceId: true } });
        expect(storedSource.sourceInstanceId).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        expect(capturedSecret.startsWith("whsec_")).toBe(true);

        const machineSub = await setupSep3415WebhookSubscriptionAt(now, {
            accountId: fixtureMachineSecret.account.id,
            automationId: fixtureMachineSecret.automation.id,
            triggerId: fixtureMachineSecret.triggerId,
            triggerRevision: 1,
            serverId: "linear-server",
            eventName: "issues.opened",
            publicBaseUrl: "https://home.happier.example",
            ttlMs: 3_600_000,
            subscribe: async () => ({ subscription: { id: "sub_machine_warn_1", refreshBefore: soonExpiresAt }, requiresMachineOnlySecret: true }),
        });
        expect(machineSub.subscriptionId).toBe("sub_machine_warn_1");
        // Happier registered both addresses itself, so nothing is left for the person to confirm.
        for (const id of [homeSub.endpointId, machineSub.endpointId]) {
            expect(await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id }, select: { providerConfirmedAt: true } }))
                .toEqual({ providerConfirmedAt: expect.any(Date) });
        }

        // Run the Home maintenance sweep: renews Home-eligible endpoint and warns Machine-secret endpoint.
        const renewedIds: string[] = [];
        vi.stubEnv("HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN", "https://private-broker.test");
        const sweep = await sweepSep3415WebhookSubscriptionRenewalsV1({
            batchSize: 10,
            now,
            renewSubscription: async (input) => {
                expect(input.signingSecret).toMatch(/^whsec_/);
                renewedIds.push(input.subscriptionId);
                return { expiresAt: extendedExpiresAt };
            },
        }).finally(() => vi.unstubAllEnvs());
        expect(sweep.examined).toBeGreaterThanOrEqual(2);
        expect(renewedIds).toContain("sub_home_renew_1");
        expect(renewedIds).not.toContain("sub_machine_warn_1");
        expect(sweep.renewed).toBeGreaterThanOrEqual(1);
        expect(sweep.warned).toBeGreaterThanOrEqual(1);

        const warnedEndpoint = await db.pluginWebhookEndpoint.findUnique({
            where: { id: machineSub.endpointId },
            select: { routingPolicy: true },
        });
        expect(warnedEndpoint?.routingPolicy).toMatchObject({
            sep3415Subscription: {
                subscriptionId: "sub_machine_warn_1",
                warningCode: "mcp_webhook_subscription_expiring_machine_required",
            },
        });
    });

    it("MCP round two: fresh and no-expiry endpoints cannot starve the retained due grant in a one-row renewal sweep", async () => {
        const now = new Date("2025-11-18T10:00:00.000Z");
        const endpointIds: string[] = [];
        for (const id of ["round-two-a", "round-two-b", "round-two-c", "round-two-d"]) {
            const fixture = await seedOfflineAutomationTriggerFixture();
            const endpoint = await setupSep3415WebhookSubscriptionV1({
                accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
                triggerRevision: 1, serverId: "linear-server", eventName: "issues.opened",
                publicBaseUrl: "https://home.happier.example",
                subscribe: async () => ({ subscription: { id, refreshBefore: null }, requiresMachineOnlySecret: false }),
            });
            endpointIds.push(endpoint.endpointId);
        }

        // Match the database's endpoint order so the ineligible grants precede the due one.
        const endpoints = await db.pluginWebhookEndpoint.findMany({
            where: { id: { in: endpointIds } }, orderBy: { id: "asc" },
            select: { id: true, routingPolicy: true },
        });
        const [fresh, noExpiry, malformed, due] = endpoints;
        if (!fresh || !noExpiry || !malformed || !due) throw new Error("Missing sweep fixture endpoints");
        const storeRetainedExpiry = async (endpoint: (typeof endpoints)[number], expiresAt: string) => {
            const policy = endpoint.routingPolicy;
            if (!policy || typeof policy !== "object" || Array.isArray(policy)) throw new Error("Missing fixture routing policy");
            const subscription = "sep3415Subscription" in policy ? policy.sep3415Subscription : undefined;
            if (!subscription || typeof subscription !== "object" || Array.isArray(subscription)) {
                throw new Error("Missing fixture subscription");
            }
            const stored = await db.pluginWebhookEndpoint.update({
                where: { id: endpoint.id },
                data: { routingPolicy: { ...policy, sep3415Subscription: { ...subscription, expiresAt } } },
                select: { routingPolicy: true },
            });
            expect(stored.routingPolicy).toHaveProperty("sep3415Subscription.expiresAt", expiresAt);
        };
        expect(noExpiry.routingPolicy).not.toHaveProperty("sep3415Subscription.expiresAt");
        await storeRetainedExpiry(fresh, "2025-11-18T11:15:00.001Z");
        await storeRetainedExpiry(malformed, "not-an-iso-deadline");
        // Preserve the retained offset spelling even if setup starts normalizing new writes.
        await storeRetainedExpiry(due, "2025-11-18T12:15:00+01:00");

        const extendedExpiry = "2025-11-19T10:00:00.000Z";
        const renewSubscription = vi.fn(async () => ({ expiresAt: extendedExpiry }));
        const sweep = () => sweepSep3415WebhookSubscriptionRenewalsV1({ batchSize: 1, now, renewSubscription });
        const first = await sweep();
        expect(renewSubscription).toHaveBeenCalledTimes(1);
        expect(renewSubscription).toHaveBeenCalledWith(expect.objectContaining({ endpointId: due.id }));
        expect(first).toMatchObject({ examined: 1, renewed: 1, warned: 0 });
        await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: due.id } })).resolves.toMatchObject({
            routingPolicy: { sep3415Subscription: { expiresAt: extendedExpiry } },
        });
        renewSubscription.mockClear();
        await expect(sweep()).resolves.toEqual({ examined: 0, renewed: 0, warned: 0 });
        expect(renewSubscription).not.toHaveBeenCalled();
    });

    it("shows a lapsed grant ahead of a history gap and reveals the gap again after renewal", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const now = Date.now();
        const expiry = now + 300_000;
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(now);
        let endpointId: string | undefined;
        try {
            const endpoint = await setupSep3415WebhookSubscriptionV1({
                accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
                triggerRevision: 1, serverId: "linear-server", eventName: "issues.opened", publicBaseUrl: "https://home.happier.example",
                subscribe: async () => ({
                    subscription: { id: "with-gap", refreshBefore: new Date(expiry).toISOString(), cursor: "gap-cursor", truncated: true },
                    requiresMachineOnlySecret: false, homeRenewalUrl: "https://events.example/mcp",
                }),
            });
            endpointId = endpoint.endpointId;
            await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
                const readTrigger = () => readWebhookTriggerFromAutomationList(app, fixture);
                vi.setSystemTime(expiry - 1);
                expect(await readTrigger()).toHaveProperty("webhookDeliveryAttention", "historyGap");
                vi.setSystemTime(expiry);
                expect(await readTrigger()).toHaveProperty("webhookDeliveryAttention", "terminated");
                const lapsed = await resetWebhookHistoryGap(app, fixture);
                expect(lapsed.statusCode, lapsed.body).toBe(200);
                expect(lapsed.json()).toEqual({ kind: "stale" });
                await sweepSep3415WebhookSubscriptionRenewalsV1({
                    now: new Date(), batchSize: 1 + await db.pluginWebhookEndpoint.count(),
                    renewSubscription: async ({ endpointId }) => endpointId === endpoint.endpointId
                        ? { expiresAt: new Date(expiry + 300_000).toISOString() } : { skipped: true },
                });
                expect(await readTrigger()).toHaveProperty("webhookDeliveryAttention", "historyGap");
                expect((await resetWebhookHistoryGap(app, fixture)).json()).toEqual({ kind: "baselined" });
                expect(await readTrigger()).not.toHaveProperty("webhookDeliveryAttention");
            });
            await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.endpointId } })).resolves.toMatchObject({
                routingPolicy: { sep3415ReplayCursor: "gap-cursor" },
            });
        } finally {
            vi.useRealTimers();
            if (endpointId) await db.pluginWebhookEndpoint.update({ where: { id: endpointId }, data: { enabled: false } });
        }
    });

    it("MCP round two: truncated initial setup shows Trigger Health history gap without admitting a Run", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            expect(await readWebhookTriggerFromAutomationList(app, fixture)).not.toHaveProperty("webhookDeliveryAttention");
            const endpoint = await setupSep3415WebhookSubscriptionV1({
                accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
                triggerRevision: 1, serverId: "linear-server", eventName: "issues.opened",
                publicBaseUrl: "https://home.happier.example",
                subscribe: async () => ({
                    subscription: { id: "round-two-setup-gap", refreshBefore: null, cursor: "setup-cursor", truncated: true },
                    requiresMachineOnlySecret: false,
                }),
            });
            expect(await readWebhookTriggerFromAutomationList(app, fixture)).toHaveProperty("webhookDeliveryAttention", "historyGap");
            const reset = await resetWebhookHistoryGap(app, fixture);
            expect(reset.statusCode, reset.body).toBe(200);
            expect(reset.json()).toEqual({ kind: "baselined" });
            expect((await resetWebhookHistoryGap(app, fixture)).json()).toEqual({ kind: "stale" });
            expect(await readWebhookTriggerFromAutomationList(app, fixture)).not.toHaveProperty("webhookDeliveryAttention");
            await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.endpointId } })).resolves.toMatchObject({
                routingPolicy: { sep3415ReplayCursor: "setup-cursor" },
            });
            await expect(db.automationRun.count({ where: { automationId: fixture.automation.id } })).resolves.toBe(0);
        });
    });

    it.each(["plain", "e2ee"] as const)("renews a %s webhook without a history gap after filtered deliveries", async mode => {
        const account = await db.account.create({ data: {
            encryptionMode: mode,
            ...(mode === "e2ee" ? createSignedAccountContentBinding() : { publicKey: randomUUID() }),
        } });
        const fixture = await seedOfflineAutomationTriggerFixture(null, account);
        const target = { accountId: account.id, machineId: fixture.machineId, installationId: "test-installation",
            materializationId: "test-materialization" };
        const staged = mode === "e2ee" ? await inTx(async tx => {
            const endpoint = await stageManagedSep3415WebhookEndpointTx(tx, {
                accountId: account.id, triggerId: fixture.triggerId, triggerRevision: 1, sourceInstanceId: "opaque-source", target,
            });
            const definition = sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "e2ee", material: { type: "dataKey", machineKey: randomBytes(32) }, randomBytes,
                writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
                binding: { v: 1, automationId: fixture.automation.id, triggerId: fixture.triggerId,
                    triggerRevision: 1, triggerKind: "pluginEvent", eventRef: fixture.eventRef, sourceSelectorId: fixture.sourceSelectorId },
                definition: { v: 1, sourceInstanceId: "opaque-source",
                    sourceConfig: { serverId: "linear-server", eventName: "issues.opened", delivery: "webhook" },
                    displayLabel: "Issues opened", filter: null, maximumObservationAgeMs: null },
            });
            await tx.automationTrigger.update({
                where: { id: fixture.triggerId },
                data: { webhookEndpointId: endpoint.endpointId, definitionEnvelope: JSON.stringify(definition) },
            });
            return endpoint;
        }) : undefined;
        const now = new Date();
        const vendorUrl = "https://mcp.linear.example/mcp";
        const input = {
            accountId: account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
            triggerRevision: 1, publicBaseUrl: "https://home.happier.example",
            subscribe: async () => ({
                subscription: { id: fixture.triggerId, refreshBefore: new Date(now.getTime() + 60_000).toISOString(), cursor: "setup" },
                requiresMachineOnlySecret: mode === "e2ee",
                homeRenewalUrl: vendorUrl,
            }),
        };
        const setup = await setupSep3415WebhookSubscriptionV1(staged
            ? { ...input, mode: "e2ee", existingEndpointId: staged.endpointId }
            : { ...input, serverId: "linear-server", eventName: "issues.opened", target });
        const route = await db.pluginWebhookRoute.findUniqueOrThrow({ where: { opaqueRouteId: setup.opaqueRouteId } });
        const endpoint = await resolveActivePluginWebhookEndpointV1({ routeId: route.id, routingKind: "accountEndpoint" });
        if (!endpoint) throw new Error("Missing active webhook endpoint");
        const trigger = { automationId: fixture.automation.id, triggerId: fixture.triggerId, triggerRevision: 1 };
        const deliver = (eventId: string, cursor: string, name = "issues.opened",
            rejectedTriggers: (typeof trigger)[] = [trigger], ordinaryTriggers: (typeof trigger)[] = []) =>
            admitVerifiedSep3415WebhookEndpointV1({
                endpoint, rawBody: Buffer.from(JSON.stringify({ eventId, cursor, name, timestamp: now.toISOString(), data: {} })),
                brokerTriggers: ordinaryTriggers,
                brokerFilterRejectedTriggers: rejectedTriggers,
            });
        const readPolicy = async () => (await db.pluginWebhookEndpoint.findUniqueOrThrow({
            where: { id: setup.endpointId }, select: { routingPolicy: true },
        })).routingPolicy;

        const retained: string[] = [];
        for (const [eventId, cursor] of [["one", "filtered-1"], ["two", "filtered-2"], ["three", "filtered-3"], ["three", "filtered-repeat"]] as const) {
            retained.push(cursor);
            if (retained.length > 2) retained.shift();
            await expect(deliver(eventId, cursor)).resolves.toEqual({ kind: "receiptAccepted" });
        }
        await expect(db.automationTriggerDisposition.count({
            where: { triggerId: fixture.triggerId, disposition: "filter_rejected" },
        })).resolves.toBe(3);

        const requestedCursors: Array<string | undefined> = [];
        const renewalGrant = (cursor: string | undefined) => {
            requestedCursors.push(cursor);
            return {
                id: fixture.triggerId, refreshBefore: null,
                cursor: "filtered-repeat", truncated: cursor === undefined || !retained.includes(cursor),
            };
        };
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
            expect(String(url)).toBe(vendorUrl);
            const request = JSON.parse(String(init?.body)) as { id: string; method: string; params: { cursor?: string } };
            expect(request.method).toBe("events/subscribe");
            return Response.json({ jsonrpc: "2.0", id: request.id, result: { resultType: "complete", ...renewalGrant(request.params.cursor) } });
        });
        try {
            await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
                if (mode === "plain") {
                    await sweepSep3415WebhookSubscriptionRenewalsV1({
                        batchSize: 500, now, renewSubscription: request => request.endpointId === setup.endpointId
                            ? renewSep3415WebhookSubscriptionOverHttpV1(request) : Promise.resolve({ skipped: true }),
                    });
                } else {
                    await renewManagedSep3415WebhooksOnMachineOnline({
                        target, now, forward: async ({ operation }) => {
                            if (operation.kind !== "subscribeSep3415") throw new Error("Expected a subscription renewal");
                            return { kind: "subscribedSep3415", subscription: renewalGrant(operation.cursor), requiresMachineOnlySecret: true };
                        },
                    });
                }
                expect(await readWebhookTriggerFromAutomationList(app, fixture)).not.toHaveProperty("webhookDeliveryAttention");
                expect(requestedCursors).toEqual(["filtered-repeat"]);
                await expect(readPolicy()).resolves.not.toHaveProperty("sep3415Subscription.expiresAt");
            });
        } finally {
            fetchSpy.mockRestore();
        }

        // The encrypted endpoint leaves event-name selection to the private verifier.
        const wrongName = mode === "plain"
            ? deliver("other-name", "wrong-position", "issues.closed")
            : deliver("other-name", "wrong-position", "issues.closed", []);
        await expect(wrongName).resolves.toMatchObject(mode === "plain"
            ? { kind: "rejected", statusCode: 400 } : { kind: "receiptAccepted" });
        await expect(deliver("old-revision", "stale-position", "issues.opened", [{ ...trigger, triggerRevision: 2 }]))
            .resolves.toEqual({ kind: "receiptAccepted" });
        await expect(readPolicy()).resolves.toHaveProperty("sep3415ReplayCursor", "filtered-repeat");
        await expect(db.automationRun.count({ where: { automationId: fixture.automation.id } })).resolves.toBe(0);

        const ordinary = await seedOfflineAutomationTriggerFixture(null, account);
        await db.automationTrigger.update({ where: { id: ordinary.triggerId }, data: { webhookEndpointId: setup.endpointId } });
        const ordinaryReference = { automationId: ordinary.automation.id, triggerId: ordinary.triggerId, triggerRevision: 1 };
        const mixed = () => deliver("mixed", "mixed-position", "issues.opened", [trigger], [ordinaryReference]);
        if (mode === "e2ee") {
            // The ingress has selected a Machine delivery but custody has yet to be admitted.
            await expect(mixed()).resolves.toMatchObject({ kind: "sealForMachine", cursor: "mixed-position" });
            await expect(readPolicy()).resolves.toHaveProperty("sep3415ReplayCursor", "filtered-repeat");
        } else {
            const where = { id: ordinary.triggerId };
            const { definitionEnvelope } = await db.automationTrigger.findUniqueOrThrow({
                where, select: { definitionEnvelope: true },
            });
            await db.automationTrigger.update({ where, data: { definitionEnvelope: "{not valid json" } });
            await expect(mixed()).resolves.toMatchObject({ kind: "rejected", statusCode: 503 });
            await expect(readPolicy()).resolves.toHaveProperty("sep3415ReplayCursor", "filtered-repeat");
            await db.automationTrigger.update({ where, data: { definitionEnvelope } });
            await expect(mixed()).resolves.toMatchObject({ kind: "accepted" });
            await expect(readPolicy()).resolves.toHaveProperty("sep3415ReplayCursor", "mixed-position");
            await expect(db.automationRun.count({ where: { automationId: ordinary.automation.id } })).resolves.toBe(1);
        }
    });


    it("MCP round two: a truncated Home refresh shows Trigger Health history gap and a null grant clears expiry", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const now = new Date();
        const endpointUrl = "https://mcp.linear.example/mcp";
        const setup = await setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
            triggerRevision: 1, serverId: "linear-server", eventName: "issues.opened", publicBaseUrl: "https://home.happier.example",
            subscribe: async () => ({
                subscription: { id: "round-two-home", refreshBefore: new Date(now.getTime() + 60_000).toISOString(), cursor: "setup-cursor" },
                requiresMachineOnlySecret: false,
                homeRenewalUrl: endpointUrl,
            }),
        });
        const readPolicy = async () => (await db.pluginWebhookEndpoint.findUniqueOrThrow({
            where: { id: setup.endpointId }, select: { routingPolicy: true },
        })).routingPolicy;
        const receivedCursors: string[] = [];
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
            expect(String(url)).toBe(endpointUrl);
            const request = JSON.parse(String(init?.body)) as { id: string; params: { cursor: string } };
            receivedCursors.push(request.params.cursor);
            return Response.json({
                jsonrpc: "2.0", id: request.id,
                result: receivedCursors.length === 1
                    ? { resultType: "complete", id: "round-two-home", refreshBefore: new Date(now.getTime() + 3 * 60_000).toISOString(), cursor: "renewed-cursor", truncated: true }
                    : { resultType: "complete", id: "round-two-home", refreshBefore: null, expiresAt: new Date(now.getTime() + 24 * 60 * 60_000).toISOString(), cursor: "final-cursor" },
            });
        });
        try {
            await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
                const sweep = () => sweepSep3415WebhookSubscriptionRenewalsV1({
                    batchSize: 500, now, renewSubscription: renewSep3415WebhookSubscriptionOverHttpV1,
                });
                expect(await readWebhookTriggerFromAutomationList(app, fixture)).not.toHaveProperty("webhookDeliveryAttention");
                await sweep();
                expect(receivedCursors).toEqual(["setup-cursor"]);
                expect.soft(await readWebhookTriggerFromAutomationList(app, fixture)).toHaveProperty("webhookDeliveryAttention", "historyGap");
                await sweep();
                expect(receivedCursors).toEqual(["setup-cursor", "renewed-cursor"]);
                const routingPolicy = await readPolicy();
                expect(routingPolicy).toHaveProperty("sep3415ReplayCursor", "final-cursor");
                expect(routingPolicy).not.toHaveProperty("sep3415Subscription.expiresAt");
                await sweep();
                expect(receivedCursors).toHaveLength(2);
                await expect(db.automationRun.count({ where: { automationId: fixture.automation.id } })).resolves.toBe(0);
            });
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it.each([undefined, "setup-cursor"])("keeps the position of a delivery accepted while its grant is being renewed (from %s)", async setupCursor => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const now = new Date();
        const refreshedExpiry = new Date(now.getTime() + 60_000).toISOString();
        let secret = "";
        const { endpointId, callbackUrl } = await setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId, triggerRevision: 1,
            serverId: "linear-server", eventName: "issues.opened", publicBaseUrl: "https://home.happier.example",
            subscribe: async ({ signingSecret }) => {
                secret = signingSecret;
                return { subscription: { id: "held-renewal", refreshBefore: new Date(now.getTime() + 30_000).toISOString(),
                    ...(setupCursor ? { cursor: setupCursor } : {}) }, requiresMachineOnlySecret: false };
            },
        });
        const app = createAuthenticatedTestApp();
        registerPluginWebhookIngressRoute(app as never, {
            env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" } as NodeJS.ProcessEnv,
            processAdmission: createPluginWebhookProcessAdmissionV1({
                maxRequests: 4, maxWorkingBytes: chargePluginWebhookWorkingBytesV1(4_096),
            }),
            distributedAdmission: { acquire: async () => ({ ok: true as const, release: async () => {} }) },
        });
        const deliver = async () => {
            const body = Buffer.from(JSON.stringify({ eventId: `evt_${randomUUID()}`, name: "issues.opened",
                timestamp: new Date().toISOString(), data: {}, cursor: "delivered-cursor" }));
            const webhookId = `msg_${randomUUID()}`;
            const webhookTimestamp = String(Math.floor(Date.now() / 1_000));
            return await app.inject({ method: "POST", url: new URL(callbackUrl).pathname, payload: body, headers: {
                "content-type": "application/json", "content-length": String(body.byteLength), "webhook-id": webhookId,
                "webhook-timestamp": webhookTimestamp,
                "webhook-signature": signStandardWebhook({ keyBytes: Buffer.from(secret.slice("whsec_".length), "base64"), webhookId, webhookTimestamp, rawBody: body }),
            } });
        };
        const startedFrom: Array<string | undefined> = [];
        const sweep = () => sweepSep3415WebhookSubscriptionRenewalsV1({ batchSize: 500, now, renewSubscription: async input => {
            if (input.endpointId !== endpointId) return { skipped: true };
            startedFrom.push(input.cursor);
            if (startedFrom.length > 1) return { expiresAt: new Date(now.getTime() + 24 * 60 * 60_000).toISOString(), cursor: "renewed-cursor" };
            const delivered = await deliver();
            expect(delivered.statusCode, delivered.body).toBe(202);
            return { expiresAt: refreshedExpiry, cursor: "older-provider-cursor" };
        } });
        const readPolicy = async () => (await db.pluginWebhookEndpoint.findUniqueOrThrow({
            where: { id: endpointId }, select: { routingPolicy: true } })).routingPolicy;
        try {
            await app.ready();
            await sweep();
            expect(await readPolicy()).toMatchObject({ sep3415ReplayCursor: "delivered-cursor",
                sep3415Subscription: { expiresAt: refreshedExpiry } });
            await sweep();
            expect(startedFrom).toEqual([setupCursor, "delivered-cursor"]);
            expect(await readPolicy()).toHaveProperty("sep3415ReplayCursor", "renewed-cursor");
        } finally {
            await app.close();
        }
    });

    it("MCP round two: reconnect forwards independent due Machine grants together and preserves each result", async () => {
        const first = await seedOfflineAutomationTriggerFixture();
        const second = await seedOfflineAutomationTriggerFixture(null, first.account);
        const target = { accountId: first.account.id, machineId: first.machineId, installationId: "declaring-installation" };
        const expiry = new Date(Date.now() + 60_000).toISOString();
        const setup = async (fixture: typeof first, eventName: string) => await setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId, triggerRevision: 1,
            serverId: "linear-server", eventName, publicBaseUrl: "https://home.happier.example",
            target: { ...target, materializationId: "declaring-materialization" },
            subscribe: async () => ({
                subscription: { id: fixture.triggerId, refreshBefore: expiry, cursor: "older-cursor" }, requiresMachineOnlySecret: true,
            }),
        });
        const firstSub = await setup(first, "issues.opened");
        const secondSub = await setup(second, "issues.updated");
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            for (const fixture of [first, second]) {
                expect(await readWebhookTriggerFromAutomationList(app, fixture)).not.toHaveProperty("webhookDeliveryAttention");
            }
            let active = 0;
            let peakActive = 0;
            const calls: string[] = [];
            await renewManagedSep3415WebhooksOnMachineOnline({
                target,
                forward: async (request) => {
                    expect(request.target).toEqual(target);
                    expect(request.operation).toMatchObject({ kind: "subscribeSep3415", cursor: "older-cursor" });
                    calls.push(request.operation.endpointId);
                    peakActive = Math.max(peakActive, ++active);
                    await new Promise<void>(resolve => setImmediate(resolve));
                    active -= 1;
                    const subscriptionId = request.operation.endpointId === firstSub.endpointId ? first.triggerId : second.triggerId;
                    return {
                        kind: "subscribedSep3415",
                        subscription: { id: subscriptionId, refreshBefore: null, cursor: `new-${subscriptionId}`, truncated: true },
                        requiresMachineOnlySecret: true,
                    };
                },
            });
            expect(calls.sort()).toEqual([firstSub.endpointId, secondSub.endpointId].sort());
            expect.soft(peakActive).toBe(2);
            for (const fixture of [first, second]) {
                expect.soft(await readWebhookTriggerFromAutomationList(app, fixture)).toHaveProperty("webhookDeliveryAttention", "historyGap");
            }
            await expect(db.automationRun.count({
                where: { automationId: { in: [first.automation.id, second.automation.id] } },
            })).resolves.toBe(0);
            const policies = await db.pluginWebhookEndpoint.findMany({
                where: { id: { in: [firstSub.endpointId, secondSub.endpointId] } },
                select: { routingPolicy: true },
            });
            expect(policies.map(({ routingPolicy }) => routingPolicy)).toEqual(expect.arrayContaining([
                expect.objectContaining({ sep3415ReplayCursor: `new-${first.triggerId}` }),
                expect.objectContaining({ sep3415ReplayCursor: `new-${second.triggerId}` }),
            ]));
            for (const { routingPolicy } of policies) expect(routingPolicy).not.toHaveProperty("sep3415Subscription.expiresAt");
        });
    });

    it.each([
        { label: "HTTP 401", status: 401 },
        { label: "JSON-RPC error", status: 200 },
        { label: "callback timeout with an offline computer", status: 200, offline: true, callbackReason: "timeout" },
        { label: "callback HTTP 5xx with an offline computer", status: 200, offline: true, callbackReason: "http_5xx" },
        { label: "callback challenge rejection with an offline computer", status: 200, offline: true, callbackReason: "challenge_failed", refused: true },
        { label: "HTTP 408 with an offline computer", status: 408, offline: true },
        { label: "HTTP 429 with an offline computer", status: 429, offline: true },
        { label: "HTTP 503 with an offline computer", status: 503, offline: true },
        { label: "HTTP 401 on a five-minute grant with a Machine-only neighbor", status: 401, shortGrants: true },
        { label: "private address blocked by policy", privateAddress: true },
        { label: "unresolved DNS with an online computer", dnsFailure: true },
        { label: "unresolved DNS with an offline computer", dnsFailure: true, offline: true },
    ])("Home renewal offers only the affected grant after $label", async ({
        status, offline, shortGrants, privateAddress, dnsFailure, callbackReason, refused,
    }) => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const issuedAt = Date.now();
        const grantLifetime = 5 * 60_000;
        const now = new Date(issuedAt + grantLifetime - 30_000);
        const expiresAt = new Date(issuedAt + grantLifetime).toISOString();
        const refreshedExpiry = new Date(now.getTime() + grantLifetime).toISOString();
        const target = { accountId: fixture.account.id, machineId: fixture.machineId, installationId: "declaring-installation" };
        const url = privateAddress ? "https://192.168.10.1/mcp"
            : dnsFailure ? "https://mcp.internal.example/mcp" : "https://mcp.linear.example/mcp";
        const oldHomeRenewal = { url, argumentHeaders: { "Mcp-Param-Team": "ENG" } };
        const newHomeRenewal = { url, argumentHeaders: { "Mcp-Param-Workspace": "ENG" } };
        const setup = await setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
            triggerRevision: 1, serverId: "linear-server", eventName: "issues.opened", publicBaseUrl: "https://home.happier.example",
            target: { ...target, materializationId: "declaring-materialization" },
            subscribe: async () => ({
                subscription: { id: "old-grant", refreshBefore: expiresAt, cursor: "saved-position", homeRenewal: oldHomeRenewal },
                requiresMachineOnlySecret: false,
            }),
        });
        const neighborFixture = shortGrants ? await seedOfflineAutomationTriggerFixture(null, fixture.account) : undefined;
        const neighbor = neighborFixture ? await setupShortGrant(
            { ...neighborFixture, machineId: fixture.machineId }, new Date(expiresAt), { machine: true },
        ) : undefined;
        const before = await readGrant(setup.endpointId);
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
            expect(String(input)).toBe(url);
            expect(new Headers(init?.headers).get("mcp-param-team")).toBe("ENG");
            const request = JSON.parse(String(init?.body)) as { id: string };
            return status === 200
                ? Response.json({ jsonrpc: "2.0", id: request.id, error: callbackReason
                    ? { code: -32027, message: "Callback endpoint error", data: { reason: callbackReason } }
                    : { code: -32602, message: "Invalid params" } })
                : new Response(null, { status });
        });
        const resolveAddresses = vi.fn(async () => []);
        const outboundSpy = privateAddress || dnsFailure ? await useRealWebhookOutboundPolicy({
            fetchAtBoundary: fetchSpy, ...(dnsFailure ? { resolveAddresses } : {}),
        }) : undefined;
        const neighborOffers: string[] = [];
        const forward = vi.fn<ForwardManagedPluginWebhookOperation>(async (request) => {
            expect(request.target).toEqual(target);
            expect(request.operation).toMatchObject({
                kind: "subscribeSep3415", endpointId: setup.endpointId, cursor: "saved-position",
            });
            if (dnsFailure) {
                expect(await readGrant(setup.endpointId)).toEqual(before);
            }
            return offline ? { kind: "unavailable", code: "target_unavailable" } : {
                kind: "subscribedSep3415",
                subscription: { id: "new-grant", refreshBefore: refreshedExpiry, homeRenewal: newHomeRenewal },
                requiresMachineOnlySecret: false,
            };
        });
        try {
            await sweepSep3415WebhookSubscriptionRenewalsV1({
                batchSize: 500, now, shortGrants,
                forward: async request => {
                    const { endpointId } = request.operation;
                    if (endpointId === setup.endpointId) return forward(request);
                    if (endpointId === neighbor?.endpointId) neighborOffers.push(endpointId);
                    return { kind: "unavailable", code: "target_unavailable" };
                },
                renewSubscription: input => input.endpointId === setup.endpointId
                    ? renewSep3415WebhookSubscriptionOverHttpV1(input) : Promise.resolve({ skipped: true }),
            });
            expect(fetchSpy).toHaveBeenCalledTimes(privateAddress || dnsFailure ? 0 : 1);
            if (outboundSpy) expect(outboundSpy).toHaveBeenCalledTimes(1);
            if (dnsFailure) expect(resolveAddresses).toHaveBeenCalledWith("mcp.internal.example");
            const renewed = await readGrant(setup.endpointId);
            if (refused) {
                expect(renewed).toMatchObject({ subscriptionId: "old-grant", expiresAt, warningCode: expect.any(String) });
                expect(renewed).not.toHaveProperty("homeRenewal");
                expect(renewed).not.toHaveProperty("mcpEndpointUrl");
            } else if (offline) {
                expect(renewed).toEqual(before);
                expect(renewed).not.toHaveProperty("warningCode");
            } else {
                expect(renewed).toMatchObject({ subscriptionId: "new-grant", expiresAt: refreshedExpiry, homeRenewal: newHomeRenewal });
                expect(renewed).not.toHaveProperty("warningCode");
            }
            expect(forward).toHaveBeenCalledTimes(1);
            if (neighbor) expect(neighborOffers).toEqual([neighbor.endpointId]);
        } finally {
            outboundSpy?.mockRestore();
            fetchSpy.mockRestore();
            await db.pluginWebhookEndpoint.updateMany({
                where: { id: { in: neighbor ? [setup.endpointId, neighbor.endpointId] : [setup.endpointId] } },
                data: { enabled: false },
            });
        }
    });

    it("hourly maintenance renews through the replacement computer and warns when another target cannot be reached", async () => {
        const online = await seedOfflineAutomationTriggerFixture();
        const offline = await seedOfflineAutomationTriggerFixture();
        const now = new Date();
        // It expires before the next hourly pass.
        const expiry = new Date(now.getTime() + 50 * 60_000).toISOString();
        // A server that gives an hour at a time: the renewed grant is due again on the next pass.
        const renewedExpiry = new Date(now.getTime() + 60 * 60_000).toISOString();
        const setup = async (fixture: typeof online) => await setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId, triggerRevision: 1,
            serverId: "linear-server", eventName: "issues.opened", publicBaseUrl: "https://home.happier.example",
            target: { machineId: fixture.machineId, installationId: "declaring-installation", materializationId: "declaring-materialization" },
            subscribe: async () => ({
                subscription: { id: fixture.triggerId, refreshBefore: expiry, cursor: "older-cursor" }, requiresMachineOnlySecret: true,
            }),
        });
        const onlineSub = await setup(online);
        const offlineSub = await setup(offline);
        const replacement = { machineId: randomUUID(), installationId: "replacement-installation", materializationId: "replacement-materialization" };
        await db.machine.create({ data: {
            id: replacement.machineId, accountId: online.account.id, metadata: "{}", installationId: replacement.installationId,
        } });
        // The helper stages an unenriched version. Production enrollment records the admitted version.
        const { revision } = await db.pluginWebhookEndpoint.update({
            where: { id: onlineSub.endpointId }, data: { targetPluginVersion: "0.3.0" },
        });
        const moved = await retargetPluginWebhookEndpointV1({
            accountId: online.account.id, webhookEndpointId: onlineSub.endpointId, expectedRevision: revision,
            idempotencyKey: "renew-after-retarget",
            target: {
                materialization: { machineId: replacement.machineId, materializationId: replacement.materializationId, pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1 },
                machineInstallationId: replacement.installationId, pluginVersion: "0.3.0",
            },
        });
        expect(moved.kind).toBe("retargeted");
        const env = {};
        const policy = readRetentionPolicyFromEnv(env);
        const asked: string[] = [];
        const sweep = async () => await runRetentionSweep({
            policy, env, now, scheduled: true,
            forwardManagedPluginWebhook: async ({ target, operation }) => {
                asked.push(operation.endpointId);
                if (target.machineId !== replacement.machineId) return { kind: "unavailable", code: "target_unavailable" };
                expect(target).toMatchObject({ accountId: online.account.id, installationId: replacement.installationId });
                expect(operation).toMatchObject({
                    endpointId: onlineSub.endpointId, publicUrl: onlineSub.callbackUrl, materializationId: replacement.materializationId,
                });
                return { kind: "subscribedSep3415", subscription: { id: online.triggerId, refreshBefore: renewedExpiry }, requiresMachineOnlySecret: true };
            },
        });
        await sweep();
        expect(asked.sort()).toEqual([onlineSub.endpointId, offlineSub.endpointId].sort());
        const readSubscription = async (id: string) => (await db.pluginWebhookEndpoint.findUniqueOrThrow({
            where: { id }, select: { routingPolicy: true },
        })).routingPolicy;
        const renewed = await readSubscription(onlineSub.endpointId);
        expect(renewed).toHaveProperty("sep3415Subscription.expiresAt", renewedExpiry);
        expect(renewed).not.toHaveProperty("sep3415Subscription.warningCode");
        expect(await readSubscription(offlineSub.endpointId))
            .toHaveProperty("sep3415Subscription.warningCode", "mcp_webhook_subscription_expiring_machine_required");
    });

    it.each([
        { encryptionMode: "plain", code: -32024, data: { reason: "provider-private-details" }, attention: "access_denied" },
        { encryptionMode: "e2ee", code: -32023, data: { kind: "event" }, attention: "definitionStale" },
        { encryptionMode: "plain", code: -32026, data: { feature: "payloadSchema", reason: "schema_changed" }, attention: "sourceContractIncompatible" },
        { encryptionMode: "e2ee", code: -32099, data: {}, attention: "terminated" },
    ] as const)("MCP round two: verified controls report $attention on $encryptionMode without admitting a Run", async ({ encryptionMode, code, data, attention }) => {
        const account = await db.account.create({ data: {
            encryptionMode,
            ...(encryptionMode === "e2ee" ? createSignedAccountContentBinding() : { publicKey: randomUUID() }),
        } });
        const fixture = await seedOfflineAutomationTriggerFixture(null, account);
        let signingSecret = "";
        const subscriptionId = "round-two-controls";
        const now = new Date("2024-01-01T10:00:00.000Z");
        const staged = encryptionMode === "e2ee" ? await inTx(async tx => {
            const stagedEndpoint = await stageManagedSep3415WebhookEndpointTx(tx, {
                accountId: account.id, triggerId: fixture.triggerId, triggerRevision: 1, sourceInstanceId: "opaque-source",
                target: { machineId: fixture.machineId, installationId: "test-installation", materializationId: "test-materialization" },
            });
            await tx.automationTrigger.update({
                where: { id: fixture.triggerId },
                data: { webhookEndpointId: stagedEndpoint.endpointId },
                select: { id: true },
            });
            return stagedEndpoint;
        }) : undefined;
        const subscription = {
            accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
            triggerRevision: 1, publicBaseUrl: "https://home.happier.example",
            subscribe: async (request: { signingSecret?: string }) => {
                signingSecret = request.signingSecret ?? "";
                return {
                    subscription: { id: subscriptionId, refreshBefore: encryptionMode === "e2ee" ? null : new Date(now.getTime() + 60_000).toISOString(), cursor: "old-cursor" },
                    requiresMachineOnlySecret: false,
                };
            },
        };
        const endpoint = await setupSep3415WebhookSubscriptionAt(now, staged
            ? { ...subscription, mode: "e2ee", existingEndpointId: staged.endpointId }
            : { ...subscription, serverId: "linear-server", eventName: "issues.opened" });
        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        registerPluginWebhookIngressRoute(app, {
            env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" },
            processAdmission: createPluginWebhookProcessAdmissionV1({ maxRequests: 4, maxWorkingBytes: chargePluginWebhookWorkingBytesV1(4_096) }),
            distributedAdmission: { acquire: async () => ({ ok: true as const, release: async () => {} }) },
        });
        const post = async (control: Record<string, unknown>, webhookId: string, signature?: string) => {
            const rawBody = Buffer.from(JSON.stringify(control));
            const webhookTimestamp = String(Math.floor(Date.now() / 1_000));
            return await app.inject({
                method: "POST", url: `/v1/plugins/webhooks/${endpoint.opaqueRouteId}`,
                headers: {
                    "content-type": "application/json", "content-length": String(rawBody.byteLength),
                    "webhook-id": webhookId, "webhook-timestamp": webhookTimestamp, "x-mcp-subscription-id": subscriptionId,
                    "webhook-signature": signature ?? signStandardWebhook({
                        keyBytes: Buffer.from(signingSecret.slice("whsec_".length), "base64"), webhookId, webhookTimestamp, rawBody,
                    }),
                },
                payload: rawBody,
            });
        };
        const readTrigger = async (attention: string, reason?: string) => {
            const response = await app.inject({ method: "GET", url: "/v3/automations", headers: { "x-test-user-id": fixture.account.id } });
            expect(response.statusCode, response.body).toBe(200);
            const { automations } = AutomationDefinitionListResponseSchema.parse(response.json());
            const trigger = automations[0]?.triggers[0];
            expect(trigger).toMatchObject({ id: fixture.triggerId, webhookDeliveryAttention: attention });
            if (reason) expect(trigger).toHaveProperty("webhookTerminationReason", reason);
            else expect(trigger).not.toHaveProperty("webhookTerminationReason");
            expect(response.body).not.toContain("provider-private-details");
        };
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(now);
        try {
            const gap = { type: "gap", cursor: "provider-baseline" };
            expect((await post(gap, "msg_gap_invalid", "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")).statusCode).toBe(401);
            expect((await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.endpointId } })).routingPolicy)
                .toHaveProperty("sep3415ReplayCursor", "old-cursor");
            expect((await post(gap, "msg_gap_round_two")).statusCode).toBe(202);
            expect((await post(gap, "msg_gap_round_two")).statusCode).toBe(202);
            expect((await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.endpointId } })).routingPolicy)
                .toHaveProperty("sep3415ReplayCursor", "provider-baseline");
            await readTrigger("historyGap");
            const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
            expect((await resetWebhookHistoryGap(app, fixture, { accountId: other.id })).statusCode).toBe(404);
            expect((await resetWebhookHistoryGap(app, fixture, { authTokenKind: "api_token" })).statusCode).toBe(403);
            expect((await resetWebhookHistoryGap(app, fixture, { triggerRevision: 2 })).json()).toEqual({ kind: "stale" });
            await readTrigger("historyGap");
            const reset = await resetWebhookHistoryGap(app, fixture);
            expect(reset.statusCode, reset.body).toBe(200);
            expect(reset.json()).toEqual({ kind: "baselined" });
            expect(await readWebhookTriggerFromAutomationList(app, fixture)).not.toHaveProperty("webhookDeliveryAttention");
            expect((await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.endpointId } })).routingPolicy)
                .toHaveProperty("sep3415ReplayCursor", "provider-baseline");
            const laterGap = { type: "gap", cursor: "later-provider-baseline" };
            expect((await post(laterGap, "msg_gap_round_two_later")).statusCode).toBe(202);
            expect((await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.endpointId } })).routingPolicy)
                .toHaveProperty("sep3415ReplayCursor", "later-provider-baseline");
            expect((await post(gap, "msg_gap_round_two")).statusCode).toBe(202);
            expect((await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.endpointId } })).routingPolicy)
                .toHaveProperty("sep3415ReplayCursor", "later-provider-baseline");
            await expect(db.automationRun.count({ where: { automationId: fixture.automation.id } })).resolves.toBe(0);
            await readTrigger("historyGap");
            const renewSubscription = vi.fn(async () => ({ expiresAt: new Date(now.getTime() + 180_000).toISOString(), cursor: "after-gap" }));
            const sweep = () => sweepSep3415WebhookSubscriptionRenewalsV1({ batchSize: 10, now, renewSubscription });
            if (encryptionMode === "plain") {
                await expect(sweep()).resolves.toMatchObject({ examined: 1, renewed: 1 });
                expect((await post(laterGap, "msg_gap_round_two_later")).statusCode).toBe(202);
            }
            const ended = { type: "terminated", error: { code, message: "provider-private-details", data } };
            expect((await post(ended, "msg_terminated_round_two")).statusCode).toBe(202);
            const storedPolicy = (await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.endpointId } })).routingPolicy;
            expect(storedPolicy).toHaveProperty("sep3415ReplayCursor", encryptionMode === "plain" ? "after-gap" : "later-provider-baseline");
            expect(storedPolicy).toHaveProperty("sep3415DeliveryAttention", "terminated");
            expect(JSON.stringify(storedPolicy)).not.toContain("provider-private-details");
            expect((await post(ended, "msg_terminated_round_two")).statusCode).toBe(202);
            renewSubscription.mockClear();
            await expect(sweep()).resolves.toEqual({ examined: 0, renewed: 0, warned: 0 });
            expect(renewSubscription).not.toHaveBeenCalled();
            await expect(db.automationRun.count({ where: { automationId: fixture.automation.id } })).resolves.toBe(0);
            expect((await resetWebhookHistoryGap(app, fixture)).json()).toEqual({ kind: "stale" });
            await readTrigger("terminated", attention === "terminated" ? undefined : attention);
        } finally {
            vi.useRealTimers();
            await app.close();
        }
    });

    it.each(["malformed expiry", "unreadable metadata"] as const)(
        "retires a saved SEP-3415 route and reports unconfirmed provider cleanup for %s",
        async (storedGrant) => {
            const fixture = await seedOfflineAutomationTriggerFixture();
            const refreshBefore = new Date(Date.now() + 60_000).toISOString();
            const sub = await setupSep3415WebhookSubscriptionV1({
                accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId, triggerRevision: 1,
                serverId: "linear-server", eventName: "issues.opened", publicBaseUrl: "https://home.happier.example",
                subscribe: async () => ({ subscription: { id: "retained-grant", refreshBefore }, requiresMachineOnlySecret: false }),
            });
            const where = { id: sub.endpointId };
            const { providerRepositoryHookId, routeId, routingPolicy } = await db.pluginWebhookEndpoint.findUniqueOrThrow({ where });
            expect(providerRepositoryHookId).toBe(sub.subscriptionId);
            if (!routingPolicy || typeof routingPolicy !== "object" || Array.isArray(routingPolicy)) {
                throw new Error("Expected persisted webhook routing policy");
            }
            const grant = "sep3415Subscription" in routingPolicy ? routingPolicy.sep3415Subscription : undefined;
            if (!grant || typeof grant !== "object" || Array.isArray(grant)) throw new Error("Expected persisted SEP-3415 grant");
            expect(grant).toHaveProperty("expiresAt", refreshBefore);
            await db.pluginWebhookEndpoint.update({
                where,
                data: { routingPolicy: { ...routingPolicy, sep3415Subscription: storedGrant === "malformed expiry"
                    ? { ...grant, expiresAt: "not-an-expiry" } : "unreadable-grant" } },
            });

            const forward = vi.fn(async () => { throw new Error("Unexpected Machine cleanup"); });
            await withAuthenticatedTestApp(app => {
                app.decorate("forwardManagedPluginWebhookToMachine", forward);
                registerAutomationV3Routes(app);
            }, async app => {
                const deleted = await app.inject({
                    method: "DELETE", url: `/v3/automations/${fixture.automation.id}/triggers`,
                    headers: { "x-test-user-id": fixture.account.id },
                    payload: { triggerId: fixture.triggerId, expectedRevision: 1 },
                });
                expect(deleted.statusCode, deleted.body).toBe(200);
                expect(deleted.json().triggers).toEqual([]);
                expect(await db.pluginWebhookEndpoint.findUniqueOrThrow({ where }))
                    .toMatchObject({ enabled: false, revokedAt: expect.any(Date) });
                expect(await resolveActivePluginWebhookEndpointV1({ routeId, routingKind: "accountEndpoint" })).toBeNull();
                expect(forward).not.toHaveBeenCalled();
                expect(deleted.json().managedGithubRepositoryHookRemovalError).toBe("mcp_webhook_removal_unconfirmed");
            });
        },
    );

    it.each(["plain", "e2ee"] as const)("keeps renewing a %s Home-owned subscription after adding a Broker", async mode => {
        const account = await db.account.create({ data: {
            encryptionMode: mode,
            ...(mode === "e2ee" ? createSignedAccountContentBinding() : { publicKey: randomUUID() }),
        } });
        const fixture = await seedOfflineAutomationTriggerFixture(null, account);
        const target = { accountId: account.id, machineId: fixture.machineId, installationId: "test-installation",
            materializationId: "test-materialization" };
        const staged = mode === "e2ee" ? await inTx(async tx => {
            const endpoint = await stageManagedSep3415WebhookEndpointTx(tx, {
                accountId: account.id, triggerId: fixture.triggerId, triggerRevision: 1, sourceInstanceId: "opaque-source", target,
            });
            const definition = sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "e2ee", material: { type: "dataKey", machineKey: randomBytes(32) }, randomBytes,
                writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
                binding: { v: 1, automationId: fixture.automation.id, triggerId: fixture.triggerId,
                    triggerRevision: 1, triggerKind: "pluginEvent", eventRef: fixture.eventRef, sourceSelectorId: fixture.sourceSelectorId },
                definition: { v: 1, sourceInstanceId: "opaque-source",
                    sourceConfig: { serverId: "linear-server", eventName: "issues.opened", delivery: "webhook" },
                    displayLabel: "Issues opened", filter: null, maximumObservationAgeMs: null },
            });
            await tx.automationTrigger.update({
                where: { id: fixture.triggerId },
                data: { webhookEndpointId: endpoint.endpointId, definitionEnvelope: JSON.stringify(definition) },
            });
            return endpoint;
        }) : undefined;
        const now = new Date();
        const expiry = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
        let signingSecret: string | undefined;
        const subscribe = async (request: { signingSecret?: string }) => {
            signingSecret = request.signingSecret;
            return { subscription: { id: fixture.triggerId, refreshBefore: expiry(10) }, requiresMachineOnlySecret: true };
        };
        const input = { accountId: account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId,
            triggerRevision: 1, publicBaseUrl: "https://home.happier.example", subscribe };
        const endpoint = await setupSep3415WebhookSubscriptionV1(staged
            ? { ...input, mode: "e2ee", existingEndpointId: staged.endpointId }
            : { ...input, serverId: "linear-server", eventName: "issues.opened", target });
        expect(signingSecret).toMatch(/^whsec_/);
        vi.stubEnv("HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN", "https://private-broker.test");
        try {
            let refreshBefore = expiry(15);
            const forward = vi.fn<ForwardManagedPluginWebhookOperation>(async ({ operation }) => {
                if (operation.endpointId !== endpoint.endpointId) return { kind: "unavailable", code: "target_unavailable" };
                expect(operation).toMatchObject({ kind: "subscribeSep3415", signingSecret });
                return { kind: "subscribedSep3415", subscription: { id: fixture.triggerId, refreshBefore },
                    requiresMachineOnlySecret: mode === "plain" };
            });
            const readEndpoint = () => db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.endpointId } });
            await renewManagedSep3415WebhooksOnMachineOnline({ target, forward, now });
            expect(forward).toHaveBeenCalledTimes(1);
            expect((await readEndpoint()).routingPolicy).toHaveProperty("sep3415Subscription.expiresAt", refreshBefore);
            refreshBefore = expiry(20);
            await sweepSep3415WebhookSubscriptionRenewalsV1({
                batchSize: 500, now, forward, renewSubscription: async () => ({ skipped: true }),
            });
            const calls = forward.mock.calls.filter(([{ operation }]) => operation.endpointId === endpoint.endpointId);
            expect(calls).toHaveLength(2);
            expect((await readEndpoint()).routingPolicy).toHaveProperty("sep3415Subscription.expiresAt", refreshBefore);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("keeps the refreshed expiry when a previously started Home sweep finishes after Machine reconnect", async () => {
        const home = await seedOfflineAutomationTriggerFixture();
        const machine = await seedOfflineAutomationTriggerFixture();
        const target = { accountId: machine.account.id, machineId: machine.machineId, installationId: "declaring-installation" };
        const expiry = new Date(Date.now() + 60_000).toISOString();
        const refreshedExpiry = new Date(Date.now() + 3_600_000).toISOString();
        const setup = async (fixture: typeof machine, requiresMachineOnlySecret: boolean) => await setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId, triggerRevision: 1,
            serverId: "linear-server", eventName: "issues.opened", publicBaseUrl: "https://home.happier.example",
            ...(requiresMachineOnlySecret ? { target: { ...target, materializationId: "declaring-materialization" } } : {}),
            subscribe: async () => ({
                subscription: { id: fixture.triggerId, refreshBefore: expiry }, requiresMachineOnlySecret,
            }),
        });
        const homeSubscription = await setup(home, false);
        const machineSubscription = await setup(machine, true);

        await sweepSep3415WebhookSubscriptionRenewalsV1({
            batchSize: 500, // Earlier cases leave due subscriptions; a small page can miss this one.
            now: new Date(),
            renewSubscription: async ({ endpointId }) => {
                if (endpointId === homeSubscription.endpointId) {
                    // This independent provider call keeps the sweep's older warning snapshot in flight.
                    await renewManagedSep3415WebhooksOnMachineOnline({
                        target, forward: async () => ({
                            kind: "subscribedSep3415", subscription: { id: machine.triggerId, refreshBefore: refreshedExpiry },
                            requiresMachineOnlySecret: true,
                        }),
                    });
                }
                return { expiresAt: refreshedExpiry };
            },
        });

        const endpoint = await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: machineSubscription.endpointId } });
        expect(endpoint.routingPolicy).toMatchObject({ sep3415Subscription: { expiresAt: refreshedExpiry } });
        expect(endpoint.routingPolicy).not.toHaveProperty("sep3415Subscription.warningCode");
    });

    it.each([
        ["the default policy", {}, false],
        ["an explicit dry run", { HAPPIER_SERVER_RETENTION__DRY_RUN: "true" }, false],
        ["a header-routed event with the Machine offline", {}, true],
    ] as const)("W4D-R7: scheduled Home maintenance renews expiring subscriptions under %s", async (_label, env, headerRouted) => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const now = new Date("2026-12-09T14:00:00.000Z");
        const soonExpiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
        const extendedExpiresAt = new Date(now.getTime() + 24 * 60 * 60_000).toISOString();

        // Earlier eligible endpoint rows are fresh and consume the first maintenance pages.
        for (const index of [1, 2]) {
            const fresh = await seedOfflineAutomationTriggerFixture();
            await setupSep3415WebhookSubscriptionAt(now, {
                accountId: fresh.account.id,
                automationId: fresh.automation.id,
                triggerId: fresh.triggerId,
                triggerRevision: 1,
                serverId: "linear-fresh",
                eventName: "issues.updated",
                publicBaseUrl: "https://home.happier.example",
                subscribe: async () => ({
                    subscription: { id: `sub_fresh_${index}`, refreshBefore: extendedExpiresAt },
                    requiresMachineOnlySecret: false,
                }),
            });
        }

        let capturedSigningSecret = "";
        const setup = await setupSep3415WebhookSubscriptionAt(now, {
            accountId: fixture.account.id,
            automationId: fixture.automation.id,
            triggerId: fixture.triggerId,
            triggerRevision: 1,
            serverId: "linear-http-renew",
            eventName: "issues.updated",
            inputArgs: { team: "ENG" },
            publicBaseUrl: "https://home.happier.example",
            ttlMs: 3_600_000,
            subscribe: async (req) => {
                capturedSigningSecret = req.signingSecret;
                const url = "https://mcp.linear.example/mcp";
                return {
                    subscription: {
                        id: "sub_intrinsic_renew_1", refreshBefore: soonExpiresAt, cursor: "initial-watermark",
                        ...(headerRouted ? { homeRenewal: { url, argumentHeaders: { "Mcp-Param-team": "ENG" } } } : {}),
                    },
                    requiresMachineOnlySecret: false,
                    ...(!headerRouted ? { homeRenewalUrl: url } : {}),
                };
            },
        });

        const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
            expect(String(url)).toBe("https://mcp.linear.example/mcp");
            expect(new Headers(init?.headers).get("mcp-protocol-version")).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
            expect(new Headers(init?.headers).get("mcp-method")).toBe("events/subscribe");
            expect(new Headers(init?.headers).get("mcp-name")).toBe("issues.updated");
            expect(new Headers(init?.headers).get("mcp-param-team")).toBe(headerRouted ? "ENG" : null);
            const payload = JSON.parse(String(init?.body ?? "{}")) as {
                id: string;
                method?: string;
                params?: {
                    _meta?: Record<string, unknown>;
                    name?: string;
                    arguments?: Record<string, unknown>;
                    delivery?: { mode?: string; url?: string; secret?: string };
                    cursor?: string;
                };
            };
            expect(payload.method).toBe("events/subscribe");
            expect(payload.params?._meta?.[MCP_PROTOCOL_VERSION_META_KEY]).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
            expect(payload.params?.name).toBe("issues.updated");
            expect(payload.params?.arguments).toEqual({ team: "ENG" });
            expect(payload.params?.cursor).toBe("initial-watermark");
            expect(payload.params?.delivery).toEqual({
                mode: "webhook",
                url: setup.callbackUrl,
                secret: capturedSigningSecret,
            });
            const response = {
                jsonrpc: "2.0", id: payload.id,
                result: { resultType: "complete", id: "sub_intrinsic_renew_2", refreshBefore: extendedExpiresAt, cursor: "renewal-watermark" },
            };
            return _label === "the default policy"
                ? Response.json(response)
                : new Response(`data: ${JSON.stringify(response)}\n\n`, { headers: { "content-type": "text/event-stream" } });
        });

        try {
            expect(await runRetentionDryRun({ env, now })).toMatchObject({ status: "ok" });
            expect(fetchSpy).not.toHaveBeenCalled();
            const policy = { ...readRetentionPolicyFromEnv(env), batchSize: 1, maxCandidatesPerRulePerRun: 1 };
            const cycleLength = 1 + await db.pluginWebhookEndpoint.count();
            let result = await runRetentionSweep({ policy, env, now, scheduled: true });
            for (let tick = 1; tick < cycleLength && fetchSpy.mock.calls.length === 0; tick += 1) {
                result = await runRetentionSweep({ policy, env, now, scheduled: true });
            }
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(result.byRule.sep3415WebhookSubscriptionRenewal).toBe(0);

            const updated = await db.pluginWebhookEndpoint.findUnique({
                where: { id: setup.endpointId },
                select: { routingPolicy: true },
            });
            expect(updated?.routingPolicy).toMatchObject({
                sep3415ReplayCursor: "renewal-watermark",
                sep3415Subscription: {
                    subscriptionId: "sub_intrinsic_renew_2",
                    expiresAt: extendedExpiresAt,
                    renewedAt: now.toISOString(),
                },
            });
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it("W5C-R7-WEBHOOK: echoes signed Beta verification challenges with HTTP 200 and 0 DB runs", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const now = new Date();
        let capturedSecret = "";
        const setup = await setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id,
            automationId: fixture.automation.id,
            triggerId: fixture.triggerId,
            triggerRevision: 1,
            serverId: "linear-challenge-server",
            eventName: "issues.opened",
            publicBaseUrl: "https://home.happier.example",
            subscribe: async (req) => {
                capturedSecret = req.signingSecret;
                return { subscription: { id: "sub_challenge_1" }, requiresMachineOnlySecret: false };
            },
        });
        const keyBytes = Buffer.from(capturedSecret.slice("whsec_".length), "base64");
        const challengeBody = Buffer.from(JSON.stringify({
            type: "verification",
            challenge: "beta-challenge-token-9876",
        }), "utf8");
        const webhookTimestamp = String(Math.floor(now.getTime() / 1_000));
        const webhookId = "msg_challenge_1";
        const signature = signStandardWebhook({
            keyBytes,
            webhookId,
            webhookTimestamp,
            rawBody: challengeBody,
        });

        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerPluginWebhookIngressRoute(app as never, {
            env: {
                HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
                HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
                HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID,
            } as NodeJS.ProcessEnv,
            processAdmission: createPluginWebhookProcessAdmissionV1({
                maxRequests: 4,
                maxWorkingBytes: chargePluginWebhookWorkingBytesV1(4_096),
            }),
            distributedAdmission: { acquire: async () => ({ ok: true as const, release: async () => {} }) },
        });
        await app.ready();
        try {
            const res = await app.inject({
                method: "POST",
                url: `/v1/plugins/webhooks/${setup.opaqueRouteId}`,
                headers: {
                    "content-type": "application/json",
                    "content-length": String(challengeBody.byteLength),
                    "webhook-id": webhookId,
                    "webhook-timestamp": webhookTimestamp,
                    "webhook-signature": signature,
                },
                payload: challengeBody,
            });
            expect(res.statusCode).toBe(200);
            expect(res.headers["cache-control"]).toBe("no-store");
            expect(res.json()).toEqual({ challenge: "beta-challenge-token-9876" });
            const runs = await db.automationRun.findMany({ where: { automationId: fixture.automation.id } });
            expect(runs).toHaveLength(0);
        } finally {
            await app.close();
        }
    });

    it.each(["home renewal refused", "computer offline"] as const)("shows a lapsed five-minute grant when %s", async (failure) => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const now = Date.now();
        const lifetimeMs = 5 * 60_000;
        const expiry = now + lifetimeMs;
        const needsMachine = failure === "computer offline";
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(now);
        try {
            const { endpointId } = await setupSep3415WebhookSubscriptionV1({
                accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId, triggerRevision: 1,
                serverId: "tasks", eventName: "task.updated", publicBaseUrl: "https://home.happier.example",
                subscribe: async () => ({
                    subscription: { id: "short-grant", refreshBefore: new Date(expiry).toISOString() },
                    requiresMachineOnlySecret: needsMachine,
                    ...(!needsMachine ? { homeRenewalUrl: "https://mcp.tasks.example/mcp" } : {}),
                }),
            });
            const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
                const payload = JSON.parse(String(init?.body)) as { id: string };
                return Response.json({ jsonrpc: "2.0", id: payload.id, error: { code: -32602, message: "Renewal refused" } });
            });
            try {
                await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
                    const readTrigger = () => readWebhookTriggerFromAutomationList(app, fixture);
                    expect(await readTrigger()).not.toHaveProperty("webhookDeliveryAttention");
                    const sweep = () => sweepSep3415WebhookSubscriptionRenewalsV1({
                        batchSize: 500, now: new Date(),
                        renewSubscription: input => input.endpointId === endpointId
                            ? renewSep3415WebhookSubscriptionOverHttpV1(input) : Promise.resolve({ skipped: true }),
                    });
                    await sweep();
                    expect(fetchSpy).toHaveBeenCalledTimes(needsMachine ? 0 : 1);
                    vi.setSystemTime(expiry - 1);
                    expect(await readTrigger()).not.toHaveProperty("webhookDeliveryAttention");
                    vi.setSystemTime(expiry);
                    expect(await readTrigger()).toMatchObject({ webhookDeliveryAttention: "terminated" });
                    if (!needsMachine) {
                        fetchSpy.mockImplementationOnce(async (_url, init) => {
                            const request = JSON.parse(String(init?.body)) as { id: string };
                            return Response.json({
                                jsonrpc: "2.0", id: request.id,
                                result: { resultType: "complete", id: "renewed-grant", refreshBefore: new Date(expiry + lifetimeMs).toISOString() },
                            });
                        });
                        const told = vi.spyOn(eventRouter, "emitUpdate");
                        await sweep();
                        expect(told.mock.calls.filter(([update]) => update.userId === fixture.account.id
                            && update.payload.body.t === "automation-source-status-updated")).toHaveLength(1);
                        told.mockRestore();
                        vi.setSystemTime(expiry + lifetimeMs - 1);
                        expect(await readTrigger()).not.toHaveProperty("webhookDeliveryAttention");
                        vi.setSystemTime(expiry + lifetimeMs);
                        expect(await readTrigger()).toMatchObject({ webhookDeliveryAttention: "terminated" });
                    }
                });
            } finally {
                fetchSpy.mockRestore();
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it("tells the other Accounts about their ended grants when one can't be told", async () => {
        const fixtures = [await seedOfflineAutomationTriggerFixture(), await seedOfflineAutomationTriggerFixture()]
            .sort((left, right) => left.account.id < right.account.id ? -1 : 1);
        const now = Date.now();
        const expiry = now + 5_000;
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(now);
        const told = vi.spyOn(eventRouter, "emitUpdate");
        const transaction = db.$transaction;
        try {
            for (const fixture of fixtures) await setupShortGrant(fixture, new Date(expiry), { machine: true });
            vi.setSystemTime(expiry);
            told.mockClear();
            // The database refuses the first Account's write.
            Reflect.set(db, "$transaction", async () => {
                Reflect.set(db, "$transaction", transaction);
                throw new Error("database busy");
            });
            await expect(publishLapsedSep3415WebhookGrantsV1(new Date(now), new Date(expiry))).rejects.toThrow("database busy");
            expect(told.mock.calls.filter(([update]) => update.payload.body.t === "automation-source-status-updated")
                .map(([update]) => update.userId)).toEqual([fixtures[1]!.account.id]);
        } finally {
            Reflect.set(db, "$transaction", transaction);
            told.mockRestore();
            vi.useRealTimers();
            for (const fixture of fixtures) await db.automation.update({ where: { id: fixture.automation.id }, data: { enabled: false } });
        }
    });

    it("tells open pages about a grant that ran out while another provider held the save", async () => {
        const renewed = await seedOfflineAutomationTriggerFixture();
        const slow = await seedOfflineAutomationTriggerFixture();
        const now = Date.now();
        const expiry = now + 5_000;
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(now);
        const told = vi.spyOn(eventRouter, "emitUpdate");
        try {
            const options = { endpointUrl: "https://events.example/mcp" };
            const { endpointId } = await setupShortGrant(renewed, new Date(expiry), options);
            const { endpointId: slowId } = await setupShortGrant(slow, new Date(expiry), options);
            const answered = Promise.withResolvers<void>();
            told.mockClear();
            await sweepSep3415WebhookSubscriptionRenewalsV1({
                batchSize: 500, now: new Date(),
                renewSubscription: async input => {
                    if (input.endpointId === endpointId) {
                        answered.resolve();
                        return { subscriptionId: "renewed-grant", expiresAt: new Date(expiry + 300_000).toISOString() };
                    }
                    if (input.endpointId === slowId) {
                        await answered.promise;
                        await new Promise(resolve => setImmediate(resolve));
                        vi.setSystemTime(expiry);
                    }
                    return { skipped: true };
                },
            });
            expect((await readGrant(endpointId))?.expiresAt).toBe(new Date(expiry + 300_000).toISOString());
            expect(told.mock.calls.filter(([update]) => update.userId === renewed.account.id
                && update.payload.body.t === "automation-source-status-updated")).toHaveLength(1);
        } finally {
            told.mockRestore();
            vi.useRealTimers();
        }
    });
});

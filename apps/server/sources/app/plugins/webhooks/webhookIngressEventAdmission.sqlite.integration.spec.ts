import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import { AutomationSourceSelectorIdV1Schema } from "@happier-dev/protocol/automations/automationEventJsonBoundsV1";
import { formatPluginWebhookEndpointIdV1 } from "@happier-dev/protocol/plugins/webhooks/endpointV1";

import type { PluginInvocationContext } from "@happier-dev/plugin-sdk";
import { createConversationConnectionForInvocation } from "../../../../../../packages/plugins/channels/src/management";
import { buildConversationConnectionWebhookEndpointEnsureInput } from "../../../../../../packages/plugins/channels/src/connectionWebhookEndpoint";
import { listConversationProviderConnectionsForCaller } from "../../../../../../packages/plugins/channels/src/reconciliation";
import { PluginEventAutomationSetupResultV1Schema } from "@happier-dev/protocol/automations/event-setup-result";
import { MemoryCollection } from "../../../../../../packages/plugins/channels/src/testkit/memoryCollection";
import { setupTelegramChatEventSource, setupTelegramChannels, testTelegramConnection } from "../../../../../../packages/plugins/channel-telegram/src/channelActions";
import { registerPluginWebhookEndpointRoutes } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookEndpointRoutes";
import { PluginWebhookActionHttpPathsV1, PluginWebhookEndpointEnsureResultV1Schema } from "@happier-dev/protocol/plugins/webhooks/endpointV1";
import { machinesRoutes } from "@/app/api/routes/machines/machinesRoutes";
import { AccountPlanResponseV1Schema } from "@happier-dev/protocol/plans/accountPlanV1";
import { auth } from "@/app/auth/auth";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { admitAutomationEventV1 } from "@/app/automations/automationEventAdmissionService";
import { subscribeHostedPresetWake } from "@/app/automations/automationScheduleWake";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { bindPresetAcquiredMachineToAutomationRunInTx } from "@/app/machines/managed/managedWake";
import { claimAutomationRun } from "@/app/automations/automationClaimService";
import { initializeWorkflowRunExecution, transitionWorkflowRun } from "@/app/workflows/workflowRunService";
import { sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows";
import { claimPluginWebhookDeliveryV1, renewPluginWebhookDeliveryV1, completePluginWebhookDeliveryV1 } from "./claimStore";
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent, normalizePluginReleaseFactsV1 } from "@happier-dev/protocol";
import { PLUGIN_MANIFEST as TELEGRAM_MANIFEST } from "@happier-dev/plugins-channel-telegram/manifest";
import { TELEGRAM_CHANNEL_ACTION_IDS, TELEGRAM_UPDATES_WEBHOOK_ID, TELEGRAM_AUTOMATION_MESSAGE_EVENT_ID } from "../../../../../../packages/plugins/channel-telegram/src/constants";
import { readDeclaredPackageAssetsV1 } from "@happier-dev/protocol/plugins/availability/packageAssetV1";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { recordPluginWebhookAutomationReply } from "./automationCustody";
import { createInitialPluginWebhookCredentialV1 } from "./credentialStore";
import { createVerifiedWebhookIngressEventDedupeKeyV1 } from "./deliveryIdentity";
import { ingestPluginWebhookV1 } from "./ingest";
import { revokePluginWebhookEndpointV1 } from "./endpointStore";

const HOME_ID = `srv_${"c".repeat(32)}`;
const NOW = new Date("2026-08-10T01:00:00.000Z");
const OBSERVATION_STARTS_AT = new Date(NOW.getTime() - 60_000);
const SOURCE_SELECTOR_ID = AutomationSourceSelectorIdV1Schema.parse("11111111-1111-4111-8111-111111111111");

function signGithubBody(secret: string, rawBody: Uint8Array): string {
    return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

async function seedHostedPreset(accountId: string, presetId: string): Promise<void> {
    const app = createAuthenticatedTestApp();
    machinesRoutes(app);
    await app.ready();
    try {
        const saved = await app.inject({
            method: "POST",
            url: "/v1/machines/presets/create",
            headers: { "x-test-user-id": accountId },
            payload: {
                homeId: HOME_ID,
                id: presetId,
                owner: { kind: "account", accountId },
                contentEncryptionMode: "plain",
                retention: { kind: "unused", afterMs: 60_000, effect: "delete" },
                wakeOnAcceptedMessage: true,
                content: {
                    t: "plain",
                    v: {
                        v: 1,
                        name: "Offline Always-On Sandbox",
                        launch: {
                            provider: { pluginId: "happier.machine.hosted", localId: "sandbox" },
                            schemaVersion: 1,
                            name: "Offline Always-On Sandbox",
                            choices: {},
                        },
                    },
                },
                recipients: [],
            },
        });
        expect(saved.statusCode, saved.body).toBe(200);
    } finally {
        await app.close();
    }
}

async function seedPresetBackedAutomationAndTrigger(params: Readonly<{
    accountId: string;
    presetId: string;
    endpointId: string;
    pluginId: string;
    eventLocalId: string;
    name: string;
}>) {
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: 2,
        triggerEvidence: null,
        workflow: {
            t: "plain",
            v: {
                workspace: { directory: "/repo" },
                executionTarget: { kind: "session" },
                inlineDefinition: {
                    version: 1,
                    blocks: [{
                        kind: "action",
                        id: "notice",
                        actionId: "notifications.notify_me",
                        input: { message: { kind: "literal", value: "Always-On reply" } },
                    }],
                },
            },
        },
        presetTarget: { homeId: HOME_ID, presetId: params.presetId },
    });
    if (recipe.kind !== "available") throw new Error("Expected valid workflow recipe");
    const automation = await db.automation.create({
        data: {
            accountId: params.accountId,
            name: params.name,
            enabled: true,
            templateVersion: 2,
            templateCiphertext: recipe.serialized,
        },
    });
    const trigger = await db.automationTrigger.create({
        data: {
            automationId: automation.id,
            kind: "pluginEvent",
            enabled: true,
            revision: 1,
            eventPluginId: params.pluginId,
            eventLocalId: params.eventLocalId,
            sourceSelectorId: SOURCE_SELECTOR_ID,
            sourceContractVersion: 1,
            observationTransport: "durablePush",
            webhookEndpointId: params.endpointId,
            observationStartsAt: OBSERVATION_STARTS_AT,
            definitionEnvelope: JSON.stringify({
                t: "plain",
                v: { v: 1, sourceInstanceId: params.endpointId },
            }),
        },
    });
    return { automation, trigger };
}

async function seedTelegramPresetEndpoint(params: Readonly<{
    accountId: string;
    presetId: string;
    opaqueRouteId: string;
    secret: string;
    sourceInstanceId: string;
}>) {
    const route = await db.pluginWebhookRoute.create({
        data: {
            opaqueRouteId: params.opaqueRouteId,
            routingKind: "accountEndpoint",
            verifierKind: "telegram_secret_token_v1",
            policyVersion: 1,
            enabled: true,
        },
    });
    await createInitialPluginWebhookCredentialV1({
        routeId: route.id,
        credentialVersionId: `cred-${randomUUID()}`,
        secret: params.secret,
        now: NOW,
    });
    const endpoint = await db.pluginWebhookEndpoint.create({
        data: {
            id: formatPluginWebhookEndpointIdV1(randomBytes(16)),
            accountId: params.accountId,
            pluginId: "happier.channel.telegram",
            webhookContributionId: TELEGRAM_UPDATES_WEBHOOK_ID,
            handlerActionId: TELEGRAM_CHANNEL_ACTION_IDS.webhookReceive,
            sourceInstanceId: params.sourceInstanceId,
            routeId: route.id,
            routingKind: "accountEndpoint",
            setupKind: "accountEndpointV1",
            routingPolicy: {
                kind: "telegramSenderAllowListV1",
                chatId: "101",
                messageThreadId: null,
                allowedSenderIds: ["555"],
            },
            enabled: true,
            revision: 1,
            executionTarget: { kind: "managedPreset", homeId: HOME_ID, presetId: params.presetId },
            targetMachineId: "offline-placeholder-machine",
            targetMachineInstallationId: "offline-placeholder-inst",
            targetMaterializationId: "offline-placeholder-mat",
            targetPluginVersion: TELEGRAM_MANIFEST.version,
        },
    });
    await db.pluginWebhookRoute.update({
        where: { id: route.id },
        data: { accountEndpointId: endpoint.id },
    });
    return { route, endpoint };
}

async function seedSharedGithubPresetEndpoint(params: Readonly<{
    routeId: string;
    accountId: string;
    presetId: string;
    installationId: string;
    sourceInstanceId: string;
}>) {
    const endpoint = await db.pluginWebhookEndpoint.create({
        data: {
            id: formatPluginWebhookEndpointIdV1(randomBytes(16)),
            accountId: params.accountId,
            pluginId: "acme.github",
            webhookContributionId: "github-events",
            handlerActionId: "handle-webhook",
            sourceInstanceId: params.sourceInstanceId,
            routeId: params.routeId,
            routingKind: "providerInstallation",
            setupKind: "githubSharedInstallationV1",
            providerInstallationId: params.installationId,
            enabled: true,
            revision: 1,
            executionTarget: { kind: "managedPreset", homeId: HOME_ID, presetId: params.presetId },
            targetMachineId: "offline-placeholder-machine",
            targetMachineInstallationId: "offline-placeholder-inst",
            targetMaterializationId: "offline-placeholder-mat",
            targetPluginVersion: "1.0.0",
        },
    });
    return endpoint;
}

describe("verified webhook/channel ingress -> admitAutomationEventV1 (Gate 2 pt 4 / P0-4)", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-webhook-ingress-event-admission-",
            initAuth: true,
            initEncrypt: true,
            sqliteConnectionLimit: 2,
            env: { HAPPIER_SERVER_IDENTITY_ID: HOME_ID },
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
            () => db.automationRunAssignment.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationEventCatalogState.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.hostedUsageBucket.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.managedMachinePreset.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it.each(["materialized machine", "Home preset"] as const)(
        "records the admitted source of a bodyless verified webhook result (%s)",
        async (placement) => {
            const account = await db.account.create({ data: { encryptionMode: "plain" } });
            const machine = await db.machine.create({ data: {
                id: randomUUID(), accountId: account.id, metadata: "{}", active: false, lastActiveAt: NOW,
            } });
            const { route, endpoint } = await seedTelegramPresetEndpoint({
                accountId: account.id, presetId: randomUUID(), opaqueRouteId: "scope-source-verified-webhook",
                secret: "scope-source-fixture", sourceInstanceId: "scope-source",
            });
            const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
                v: 2, templateVersion: 1, triggerEvidence: null,
                workflow: { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } },
            });
            if (recipe.kind !== "available") throw new Error("workflow_recipe_invalid");
            const automation = await db.automation.create({ data: {
                accountId: account.id, name: "Workflow with no assignments", enabled: true,
                templateCiphertext: recipe.serialized, templateVersion: 1, workflowDefinitionId: "builtin:keep-going",
            } });
            const trigger = await db.automationTrigger.create({ data: {
                id: randomUUID(), automationId: automation.id, kind: "pluginEvent", enabled: true, revision: 1,
                eventPluginId: endpoint.pluginId, eventLocalId: "telegram-message", sourceSelectorId: SOURCE_SELECTOR_ID,
                sourceContractVersion: 1, observationTransport: "durablePush", webhookEndpointId: endpoint.id,
                observationStartsAt: OBSERVATION_STARTS_AT,
                definitionEnvelope: JSON.stringify({ t: "plain", v: { v: 1, sourceInstanceId: endpoint.sourceInstanceId } }),
            } });
            // The verified-ingress writer consumes an authenticated delivery row.
            // Keep the endpoint's legacy target fields distinct from its admitted Machine.
            const sourceMachineId = placement === "materialized machine" ? machine.id : null;
            const sourceInstanceId = endpoint.sourceInstanceId!;
            const delivery = await db.pluginWebhookDelivery.create({ data: {
                accountId: account.id, endpointId: endpoint.id, routeId: route.id,
                deliveryIdentityDigest: "a".repeat(64), verifierKind: "telegram_secret_token_v1",
                executionTarget: sourceMachineId ? { kind: "materializedMachine", machineId: sourceMachineId } : endpoint.executionTarget!,
                targetMachineId: sourceMachineId, targetPluginId: endpoint.pluginId, targetPluginVersion: "1.0.0",
                endpointRevision: 1, endpointWebhookContributionId: endpoint.webhookContributionId,
                endpointHandlerActionId: endpoint.handlerActionId, endpointSourceInstanceId: sourceInstanceId,
                payloadKind: "plain", payload: { t: "plain", v: {} }, payloadBytes: 20n,
                wireVersion: 1, payloadVersion: 1, state: "queued",
                nextAttemptAt: NOW, metadataDeleteAt: NOW, receivedAt: NOW,
            } });
            await expect(admitAutomationEventV1({
                kind: "verifiedWebhookIngress", accountId: account.id,
                delivery: {
                    deliveryId: delivery.id, providerDeliveryId: "90001", deliveryIdentityDigest: delivery.deliveryIdentityDigest,
                    endpointId: endpoint.id, routeId: route.id, pluginId: endpoint.pluginId,
                    verifierKind: "telegram_secret_token_v1", providerInstallationId: null, sourceInstanceId, receivedAt: NOW,
                },
            })).resolves.toEqual({ kind: "ineligible", reason: "noEnabledAssignment" });
            await expect(db.automationTriggerDisposition.findMany({
                where: { triggerId: trigger.id },
                select: { sourceMachineId: true, reasonCode: true, runId: true },
            })).resolves.toEqual([{ sourceMachineId, reasonCode: "noEnabledAssignment", runId: null }]);
        },
    );

    it("keeps only the latest pending scoped subjectless verified webhook delivery and rejoins its replay", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const presetId = randomUUID();
        await seedHostedPreset(account.id, presetId);
        const secret = "scoped-delivery-secret";
        const { route, endpoint } = await seedTelegramPresetEndpoint({
            accountId: account.id, presetId, opaqueRouteId: "scoped-subjectless-delivery",
            secret, sourceInstanceId: "telegram-chat-101",
        });
        const { automation } = await seedPresetBackedAutomationAndTrigger({
            accountId: account.id, presetId, endpointId: endpoint.id,
            pluginId: "happier.channel.telegram", eventLocalId: "telegram-message", name: "Scoped deliveries",
        });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}",
        } });
        await db.automation.update({ where: { id: automation.id }, data: { scopeSessionId: session.id } });
        const send = async (updateId: number) => await ingestPluginWebhookV1({
            opaqueRouteId: route.opaqueRouteId,
            rawBody: new TextEncoder().encode(JSON.stringify({ update_id: updateId, message: {
                message_id: updateId, date: 1796320000, chat: { id: 101, type: "private" },
                from: { id: 555, is_bot: false, first_name: "Ada" }, text: "Handle this delivery",
            } })),
            headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret }, now: NOW,
        });
        const first = await send(91001);
        const second = await send(91002);
        expect(first).toMatchObject({ kind: "accepted", duplicate: false });
        expect(second).toMatchObject({ kind: "accepted", duplicate: false });
        if (first.kind !== "accepted" || second.kind !== "accepted") throw new Error("Expected accepted deliveries");
        const firstDelivery = await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: first.deliveryId } });
        const secondDelivery = await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: second.deliveryId } });
        expect(firstDelivery.automationRunId).not.toBeNull();
        expect(secondDelivery.automationRunId).not.toBeNull();
        expect(await db.automationRun.findMany({ where: { automationId: automation.id, state: "queued" }, select: { id: true } }))
            .toEqual([{ id: secondDelivery.automationRunId }]);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: firstDelivery.automationRunId! }, select: { state: true } }))
            .toEqual({ state: "skipped" });
        expect(await send(91002)).toEqual({ kind: "accepted", duplicate: true, deliveryId: second.deliveryId });
        expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(2);
    });

    it.each([
        { limit: 1, accepted: [true, false], used: 1 },
        { limit: 0, accepted: [false, false], used: 0 },
        { limit: null, accepted: [true, true], used: 0 },
    ])("reports the enforced base-only ingress allowance (limit $limit)", async ({ limit, accepted, used }) => {
        process.env.HAPPIER_FEATURE_PLANS__ENABLED = "1";
        delete process.env.HAPPIER_PLANS__CONFIG;
        // Keep the Plan screen available for the unlimited ingress case.
        process.env.HAPPIER_MACHINES__REGISTERED_PERSISTENT_MAX = "1";
        if (limit === null) delete process.env.HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX;
        else process.env.HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX = String(limit);
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const presetId = randomUUID();
        await seedHostedPreset(account.id, presetId);
        const secret = "ingress-quota-fixture";
        const { route, endpoint } = await seedTelegramPresetEndpoint({
            accountId: account.id, presetId, opaqueRouteId: "base-only-ingress-quota",
            secret, sourceInstanceId: "telegram-chat-101",
        });
        await seedPresetBackedAutomationAndTrigger({
            accountId: account.id, presetId, endpointId: endpoint.id, pluginId: "happier.channel.telegram",
            eventLocalId: "telegram-message", name: "Base-only ingress",
        });
        const now = new Date();
        const send = (updateId: number) => ingestPluginWebhookV1({
            opaqueRouteId: route.opaqueRouteId,
            rawBody: new TextEncoder().encode(JSON.stringify({
                update_id: updateId,
                message: {
                    message_id: updateId, date: Math.floor(now.getTime() / 1000),
                    chat: { id: 101, type: "private" },
                    from: { id: 555, is_bot: false, first_name: "Ada" }, text: "Base-only ingress",
                },
            })),
            headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
            now,
        });
        for (const [index, isAccepted] of accepted.entries()) {
            const result = await send(index + 91010);
            expect(result, JSON.stringify(result)).toMatchObject(isAccepted
                ? { kind: "accepted", duplicate: false }
                : { kind: "rejected", statusCode: 429, code: "quotaExceeded" });
        }
        const token = await auth.createToken(account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        await withAuthenticatedTestApp(registerAccountPlanRoute, async app => {
            const response = await app.inject({
                method: "GET", url: "/v1/account/plan?includeQuota=1",
                headers: { authorization: `Bearer ${token}` },
            });
            expect(response.statusCode).toBe(200);
            const plan = AccountPlanResponseV1Schema.parse(response.json());
            expect(plan.plan).toBeNull();
            expect(plan.offers.plans).toEqual([]);
            expect(plan.offers.baseLimits?.hostedIngressEventsPerMonth).toBe(limit ?? undefined);
            expect(plan.quota?.meters.find(meter => meter.metric === "hosted_ingress_events")).toMatchObject({
                used, baseLimit: limit, limit, remaining: limit === null ? null : limit - used,
            });
        }, { authentication: "real" });
    });

    it.each(["active", "revoked"] as const)("binds a controllerless Telegram delivery to its admitted Run machine and preserves replay and reply receipts (%s endpoint)", async (endpointState) => {
        const now = new Date();
        Object.assign(process.env, { HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: "10" });
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const presetId = randomUUID();
        await seedHostedPreset(account.id, presetId);
        // Zero machines exist — every user device and controller daemon is offline.
        expect(await db.machine.count()).toBe(0);

            const assets = readDeclaredPackageAssetsV1(TELEGRAM_MANIFEST);
            if (!assets) throw new Error("Expected Telegram package assets");
            const release = normalizePluginReleaseFactsV1({
                ref: { pluginId: TELEGRAM_MANIFEST.id, version: TELEGRAM_MANIFEST.version },
                normalizedManifest: TELEGRAM_MANIFEST,
                archiveDigestSha256: `sha256:${"a".repeat(64)}`,
                collectionContracts: [], uiSlots: [],
                packageAssetArchive: {
                    archiveDigestSha256: `sha256:${"b".repeat(64)}`,
                    resources: assets.map(asset => ({ ...asset, byteSize: 0, digestSha256: `sha256:${"0".repeat(64)}` })),
                },
            });
            await db.accountPluginIntent.create({ data: {
                accountId: account.id, pluginId: TELEGRAM_MANIFEST.id,
                desiredVersion: TELEGRAM_MANIFEST.version, enabled: true, writableCollections: [],
            } });
            await db.accountPluginRelease.create({ data: {
                accountId: account.id, pluginId: TELEGRAM_MANIFEST.id, version: TELEGRAM_MANIFEST.version,
                archiveDigestSha256: release.archiveDigestSha256, normalizedManifest: release.normalizedManifest,
                collectionContracts: [], uiSlots: [], packageAssetArchive: release.packageAssetArchive,
            } });
        const authoring = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId: randomUUID(), active: false, metadata: "{}",
            pluginMaterializationRevision: 1n,
            operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const authoringRef = { pluginId: TELEGRAM_MANIFEST.id, machineId: authoring.id, materializationId: randomUUID() };
        await db.pluginMachineMaterialization.create({ data: {
            accountId: account.id, serverIdentityId: HOME_ID, ...authoringRef, version: TELEGRAM_MANIFEST.version,
            sourceClass: "registryPackage", portableRelease: true, archiveDigestSha256: release.archiveDigestSha256,
            uiArtifacts: [], enabled: true, trustState: "trusted", observedAt: now,
        } });
        const provider = TELEGRAM_MANIFEST.contributes.targetedPluginContributions?.[0];
        if (!provider) throw new Error("Missing Telegram provider contribution");
        const targetCustody = { kind: "managed", immutableGenerationId: "channels-test-generation", installSource: "archive" } as const;
        const providerCustody = { kind: "managed", immutableGenerationId: "telegram-test-generation", installSource: "archive" } as const;
        const executionOrigin = { serverIdentityId: HOME_ID, materializationRef: authoringRef };
        const operations = Object.fromEntries(Object.entries(provider.operations ?? {}).map(([role, localId]) => [role, {
            identity: { target: { pluginId: "happier.channels" }, point: { pointId: "providers", protocol: provider.protocol },
                contributor: { pluginId: TELEGRAM_MANIFEST.id, contributionId: provider.id, immutableGenerationId: providerCustody.immutableGenerationId }, role },
            localId,
        }]));
        const credentialRef = { service: { pluginId: TELEGRAM_MANIFEST.id, localId: "telegram-bot" }, accountId: "bot:123" };
        const http = { request: async (input: { url: string }) => ({
            status: 200, finalUrl: input.url, headers: {}, body: new TextEncoder().encode(JSON.stringify({ ok: true,
                result: input.url.endsWith("/getChat") ? { id: 101, type: "private", first_name: "Ada" }
                    : { id: 123, is_bot: true, first_name: "Happier", username: "HappierBot" },
            })),
        }) };
        const telegramContext = {
            plugin: { id: TELEGRAM_MANIFEST.id, version: TELEGRAM_MANIFEST.version }, invokedAtMs: now.getTime(), surface: "plugin",
            signal: new AbortController().signal,
            caller: { kind: "plugin", pluginId: "happier.channels", contribution: { id: "connection/create", qualifiedId: "happier.channels/actions/connection/create" } },
            services: { connectedAccounts: { materialize: async () => ({ kind: "environment", env: { TELEGRAM_BOT_TOKEN: "123:test" } }) }, http },
        } as unknown as PluginInvocationContext;
        const state = new MemoryCollection();
        // The substituted services are host storage, credential, contribution-admission, and HTTP boundaries.
        const planned = await createConversationConnectionForInvocation({
            providerSelection: { target: { pluginId: "happier.channels", sourceCustody: targetCustody },
                point: { pointId: "providers", protocol: provider.protocol },
                contributor: { pluginId: TELEGRAM_MANIFEST.id, contributionId: provider.id, sourceCustody: providerCustody } },
            providerSetupInput: { credentialRef, transport: "durablePush", directChatId: "101" },
            credentialRef, selectedTransport: "durablePush",
            executionTarget: { kind: "managedPreset", homeId: HOME_ID, presetId },
        }, {
            invokedAtMs: now.getTime(), signal: new AbortController().signal,
            services: { storage: { account: { collection: () => state } },
                logger: { info() {}, warn() {}, error() {}, debug() {} },
                targetedContributions: { observeForSelf: () => ({ dispose() {}, readCurrent: async () => ({
                    occurrenceId: targetCustody.immutableGenerationId, sourceCustody: targetCustody,
                    contributions: [{ contributor: { pluginId: TELEGRAM_MANIFEST.id, contributionId: provider.id,
                        occurrenceId: providerCustody.immutableGenerationId, sourceCustody: providerCustody },
                        protocol: provider.protocol, descriptor: provider.descriptor, operations }],
                }) }) },
                actions: { executeAdmittedTargetedOperationWithExecutionOrigin: async (operation: { identity: { role: string } }, input: unknown) => ({
                    executionOrigin, result: operation.identity.role === "setup" ? await setupTelegramChannels(input, telegramContext)
                        : await testTelegramConnection(input, telegramContext),
                }) },
            },
        } as unknown as PluginInvocationContext);
        expect(planned.kind).toBe("endpointRequired");
        if (planned.kind !== "endpointRequired") throw new Error("Actual Channels setup did not require a webhook endpoint");
        const app = createAuthenticatedTestApp();
        process.env.HAPPIER_PUBLIC_SERVER_URL = "https://happier.example";
        registerPluginWebhookEndpointRoutes(app, undefined, { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" });
        let ensured: ReturnType<typeof PluginWebhookEndpointEnsureResultV1Schema.parse>;
        try {
            const response = await app.inject({ method: "POST", url: PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.ensure"],
                headers: { "x-test-user-id": account.id }, payload: buildConversationConnectionWebhookEndpointEnsureInput(planned) });
            expect(response.statusCode, response.body).toBe(200);
            ensured = PluginWebhookEndpointEnsureResultV1Schema.parse(response.json());
        } finally { await app.close(); }
        const endpoint = await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: ensured.webhookEndpointId } });
        if (!endpoint.sourceInstanceId) throw new Error("Expected endpoint.sourceInstanceId");
        const sourceInstanceId = endpoint.sourceInstanceId;
        const route = await db.pluginWebhookRoute.findUniqueOrThrow({ where: { id: endpoint.routeId } });
        const secret = ensured.oneTimeGeneratedSecret!;
        expect(endpoint.executionTarget).toEqual({ kind: "managedPreset", homeId: HOME_ID, presetId });
        expect(await db.machine.count({ where: { active: true } })).toBe(0);
        const snapshots = listConversationProviderConnectionsForCaller({
            caller: { kind: 'plugin', pluginId: TELEGRAM_MANIFEST.id, executionOrigin, materialization: authoringRef,
                contribution: { id: 'automation-setup', qualifiedId: `${TELEGRAM_MANIFEST.id}/actions/automation-setup` },
                occurrenceId: providerCustody.immutableGenerationId, sourceCustody: providerCustody },
            bindingPolicies: [], connections: [{
                v: 1, connectionId: planned.connectionId, providerPluginId: TELEGRAM_MANIFEST.id,
                providerConnectionKey: 'telegram-bot:123', providerConfigVersion: 1, providerConfig: {}, credentialRef,
                authorityEpoch: 1, enabled: true, deletionState: 'none', overlapSafety: 'providerExclusive', historyGap: null,
                transportOrigin: { serverIdentityId: HOME_ID, machineId: authoring.id },
                transport: { kind: 'durablePush', webhookEndpointId: endpoint.id, webhookSourceInstanceId: endpoint.sourceInstanceId },
            }],
        });
        const source = PluginEventAutomationSetupResultV1Schema.parse(await setupTelegramChatEventSource(
            { credentialRef, chatId: '101' }, { ...telegramContext, services: { ...telegramContext.services,
                actions: { execute: async () => snapshots },
            } } as unknown as PluginInvocationContext,
        ));
        expect(source).toMatchObject({ webhookDelivery: 'required', webhookEndpoint: {
            webhookEndpointId: endpoint.id, sourceInstanceId: endpoint.sourceInstanceId,
        } });
        expect(await db.pluginWebhookEndpoint.count()).toBe(1);
        if (!source.webhookEndpoint) throw new Error('Automation source did not reuse the Channels endpoint');
        const { automation } = await seedPresetBackedAutomationAndTrigger({
            accountId: account.id,
            presetId,
            endpointId: source.webhookEndpoint.webhookEndpointId,
            pluginId: "happier.channel.telegram",
            eventLocalId: TELEGRAM_AUTOMATION_MESSAGE_EVENT_ID,
            name: "Telegram Offline Always-On",
        });

        let wakeCount = 0;
        const unsubscribe = subscribeHostedPresetWake(() => {
            wakeCount += 1;
        });
        try {
            const rawBody = new TextEncoder().encode(JSON.stringify({
                update_id: 90001,
                message: {
                    message_id: 1,
                    date: 1796320000,
                    chat: { id: 101, type: "private" },
                    from: { id: 101, is_bot: false, first_name: "Ada" },
                    text: "Wake my sandbox",
                },
            }));
            const headers = {
                "content-type": "application/json",
                "x-telegram-bot-api-secret-token": secret,
            };

            const first = await ingestPluginWebhookV1({
                opaqueRouteId: route.opaqueRouteId,
                rawBody,
                headers,
                now: now,
            });
            expect(first).toMatchObject({ kind: "accepted", duplicate: false, deliveryId: expect.any(String) });
            if (first.kind !== "accepted") throw new Error("Expected accepted delivery");

            expect(wakeCount).toBe(1);

            const delivery = await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: first.deliveryId } });
            expect(delivery.automationRunId).toEqual(expect.any(String));
            expect(delivery.targetMachineId).toBeNull();
            expect(delivery.repliedAt).toBeNull();

            const runs = await db.automationRun.findMany({ where: { automationId: automation.id } });
            expect(runs).toHaveLength(1);
            const run = runs[0]!;
            expect(run.id).toBe(delivery.automationRunId);
            expect(run.state).toBe("queued");
            expect(run.causeKind).toBe("trigger");
            expect(run.causeTriggerKind).toBe("pluginEvent");
            expect(run.admittedPresetPlacement).toEqual({ kind: "hosted", homeId: HOME_ID, presetId, templateVersion: 2 });

            // Duplicate delivery replay via ingress must be idempotent (no second run, no second debit).
            const replay = await ingestPluginWebhookV1({
                opaqueRouteId: route.opaqueRouteId,
                rawBody,
                headers,
                now: now,
            });
            expect(replay).toEqual({ kind: "accepted", duplicate: true, deliveryId: first.deliveryId });
            expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
            const usage = await db.hostedUsageBucket.findUnique({
                where: {
                    ownerKind_ownerId_period_metric: {
                        ownerKind: "account",
                        ownerId: account.id,
                        period: now.toISOString().slice(0, 7),
                        metric: "hosted_ingress_events",
                    },
                },
                select: { settled: true },
            });
            expect(usage?.settled).toBe(1);

            // Direct replay against admitAutomationEventV1 also rejoins the exact same run idempotently.
            const directReplay = await admitAutomationEventV1({
                kind: "verifiedWebhookIngress",
                accountId: account.id,
                delivery: {
                    deliveryId: delivery.id,
                    providerDeliveryId: "90001",
                    deliveryIdentityDigest: delivery.deliveryIdentityDigest,
                    endpointId: endpoint.id,
                    routeId: route.id,
                    pluginId: "happier.channel.telegram",
                    verifierKind: "telegram_secret_token_v1",
                    providerInstallationId: null,
                    sourceInstanceId,
                    receivedAt: now,
                },
            });
            expect(directReplay).toEqual({
                kind: "rejoined",
                runIds: [run.id],
                dedupeKey: createVerifiedWebhookIngressEventDedupeKeyV1({
                    accountId: account.id,
                    pluginId: "happier.channel.telegram",
                    verifierKind: "telegram_secret_token_v1",
                    routeId: route.id,
                    endpointId: endpoint.id,
                    providerInstallationId: null,
                    sourceInstanceId,
                    providerDeliveryId: "90001",
                }),
            });

            await expect(db.automationTriggerDisposition.findMany({
                where: { automationId: automation.id },
                select: { triggerId: true, runId: true, disposition: true },
            })).resolves.toEqual([{ triggerId: run.triggerId, runId: run.id, disposition: null }]);

            // The sandbox enrollment/materialization is the external compute/installation boundary.
            // Its admitted request is the Run id, not the webhook Delivery id.
            const enrolledMachine = await db.machine.create({ data: {
                id: randomUUID(), accountId: account.id, installationId: randomUUID(), active: true,
                metadata: encodePlainMachineStoredContent({ host: "preset-sandbox", platform: "linux", happyCliVersion: "test", homeDir: "/home/sandbox", happyHomeDir: "/home/sandbox/.happier" }),
                installationPublicKey: new Uint8Array(randomBytes(32)),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
                pluginMaterializationRevision: 1n,
                operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            } });
            const materializationId = randomUUID();
            await db.pluginMachineMaterialization.create({ data: {
                accountId: account.id, serverIdentityId: HOME_ID, machineId: enrolledMachine.id,
                materializationId, pluginId: TELEGRAM_MANIFEST.id, version: TELEGRAM_MANIFEST.version,
                sourceClass: "registryPackage", portableRelease: true,
                archiveDigestSha256: release.archiveDigestSha256, uiArtifacts: [], enabled: true,
                trustState: "trusted", observedAt: now,
            } });
            const managed = await db.managedMachine.create({ data: {
                homeId: HOME_ID, custodianAccountId: account.id, presetId, presetRevision: 1,
                admittedActionRequestId: run.id, admittedInput: {}, allocation: "bound", creationState: "active",
                enrolledMachineId: enrolledMachine.id,
                launch: { provider: { pluginId: "happier.machine.hosted", localId: "sandbox" }, schemaVersion: 1, name: "Sandbox", choices: {} },
                resource: { contributionRef: { pluginId: "happier.machine.hosted", localId: "sandbox" }, schemaVersion: 1, value: {} },
                retention: { kind: "until-delete" }, wakeOnAcceptedMessage: true,
            } });
            const bind = () => inTx(tx => bindPresetAcquiredMachineToAutomationRunInTx(tx, {
                custodianAccountId: account.id, homeId: HOME_ID, runId: run.id,
                managedId: managed.id, enrolledMachineId: enrolledMachine.id,
            }));
            if (endpointState === "revoked") {
                // Revocation is after Run admission but before the acquired sandbox binds.
                expect(await revokePluginWebhookEndpointV1({
                    accountId: account.id, webhookEndpointId: endpoint.id,
                    expectedRevision: endpoint.revision, idempotencyKey: randomUUID(), now,
                })).toMatchObject({ kind: "revoked" });
            }
            expect(await bind()).toEqual({ bound: true });
            expect(await db.automationRunAssignment.findMany({
                where: { runId: run.id }, select: { machineId: true },
            })).toEqual([{ machineId: enrolledMachine.id }]);
            if (endpointState === "revoked") {
                const runClaim = await claimAutomationRun({
                    accountId: account.id, machineId: enrolledMachine.id, leaseDurationMs: 30_000,
                    scope: "workflow", recipeFeaturePolicy: { workflowsEnabled: true },
                });
                expect(runClaim.run?.id).toBe(run.id);
                expect(await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } }))
                    .toMatchObject({ targetMachineId: null, targetMachineInstallationId: null, targetMaterializationId: null });
                expect(await claimPluginWebhookDeliveryV1({
                    accountId: account.id,
                    machine: { machineId: enrolledMachine.id, machineInstallationId: enrolledMachine.installationId! },
                    now,
                })).toMatchObject({ kind: "none" });
                return;
            }
            expect(await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).toMatchObject({
                targetMachineId: enrolledMachine.id, targetMachineInstallationId: enrolledMachine.installationId,
                targetMaterializationId: materializationId,
            });
            expect(await bind()).toEqual({ bound: true, alreadyBound: true });
            const machine = { machineId: enrolledMachine.id, machineInstallationId: enrolledMachine.installationId! };
            const webhookClaim = await claimPluginWebhookDeliveryV1({ accountId: account.id, machine, now: now });
            expect(webhookClaim).toMatchObject({ kind: "delivery", deliveryId: delivery.id, envelope: delivery.payload });
            if (webhookClaim.kind !== "delivery") throw new Error("Bound webhook was not claimable");
            const startedDelivery = await renewPluginWebhookDeliveryV1({
                accountId: account.id, deliveryId: delivery.id, target: webhookClaim.target,
                lease: webhookClaim.lease, transition: "executionStarted", now: now,
            });
            expect(startedDelivery.kind).toBe("renewed");
            if (startedDelivery.kind !== "renewed") throw new Error("Webhook execution did not start");
            expect(await completePluginWebhookDeliveryV1({
                accountId: account.id, deliveryId: delivery.id, target: webhookClaim.target,
                lease: { leaseId: webhookClaim.lease.leaseId, revision: startedDelivery.revision },
                disposition: "accepted", now: now,
            })).toEqual({ kind: "settled", state: "succeeded" });
            expect(await claimPluginWebhookDeliveryV1({ accountId: account.id, machine, now: now })).toMatchObject({ kind: "none" });

            // The daemon reporting boundary supplies Run lifecycle reports; no workflow executor is asserted here.
            const runClaim = await claimAutomationRun({
                accountId: account.id, machineId: enrolledMachine.id, leaseDurationMs: 30_000,
                scope: "workflow", recipeFeaturePolicy: { workflowsEnabled: true },
            });
            expect(runClaim.run?.id).toBe(run.id);
            if (!runClaim.run || !runClaim.accountCurrentness) throw new Error("Bound Run was not claimable");
            const rootId = randomUUID();
            const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                mode: "plain",
                binding: { v: 1, purpose: "checkpoint", accountId: account.id, runId: run.id },
                checkpoint: {
                    kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId, nextSequence: "1",
                    frontier: { nextBlockOrdinal: 0, paused: false },
                },
            }));
            const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: "plain",
                binding: {
                    v: 1, purpose: "invocation_progress", accountId: account.id, runId: run.id,
                    recordId: rootId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0",
                },
                progress: {
                    kind: "happier.workflow-progress.v1", invocationPath: { blockId: "$root", scope: [] },
                    blockKind: "root", attempt: "0", logicalInvocationRecordId: rootId,
                },
            }));
            await db.automationRun.update({ where: { id: run.id }, data: { workflowAcceptedSnapshotEnvelope: "{}" } });
            const running = await initializeWorkflowRunExecution({
                accountId: account.id, runId: run.id, machineId: enrolledMachine.id,
                parentAttempt: runClaim.run.attempt, expectedRevision: runClaim.run.revision,
                checkpointEnvelope, rootInvocation: { id: rootId, contentEnvelope: rootEnvelope }, rootLifecycle: "running",
                accountCurrentness: runClaim.accountCurrentness,
            });
            expect(running.run.state).toBe("running");
            expect(await transitionWorkflowRun({
                accountId: account.id, runId: run.id, machineId: enrolledMachine.id,
                parentAttempt: runClaim.run.attempt, expectedRevision: running.run.revision,
                state: "succeeded", checkpointEnvelope, custodyState: "settled",
                invocationTransitions: [{ id: rootId, expectedLifecycle: "running", lifecycle: "completed", expectedContentRevision: 0n }],
                accountCurrentness: runClaim.accountCurrentness,
            })).toMatchObject({ state: "succeeded" });

            // Confirmed reply receipts are idempotent; this does not claim a composed outward-delivery journey.
            const repliedAt = new Date(now.getTime() + 7_000);
            const receipt = { accountId: account.id, machineId: enrolledMachine.id,
                machineInstallationId: enrolledMachine.installationId!, runId: run.id, handoffId: "unused", now: repliedAt };
            await recordPluginWebhookAutomationReply(receipt);
            await recordPluginWebhookAutomationReply({ ...receipt, now: new Date(now.getTime() + 8_000) });
            expect((await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).repliedAt).toEqual(repliedAt);
            expect(await ingestPluginWebhookV1({ opaqueRouteId: route.opaqueRouteId, rawBody, headers, now: now }))
                .toEqual({ kind: "accepted", duplicate: true, deliveryId: delivery.id });
            expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
        } finally {
            unsubscribe();
        }
    });

    it("does not collide when the exact same delivery ID arrives from two different sources or installations (P03 condition)", async () => {
        const accountA = await db.account.create({ data: { encryptionMode: "plain" } });
        const accountB = await db.account.create({ data: { encryptionMode: "plain" } });
        const presetA = randomUUID();
        const presetB = randomUUID();
        await seedHostedPreset(accountA.id, presetA);
        await seedHostedPreset(accountB.id, presetB);

        const sharedDeliveryId = "77777";

        // Source 1: Telegram endpoint on accountA.
        const tgSecret = "tg-secret-collision-test";
        const { route: tgRoute, endpoint: tgEndpoint } = await seedTelegramPresetEndpoint({
            accountId: accountA.id,
            presetId: presetA,
            opaqueRouteId: "opaque-tg-collision",
            secret: tgSecret,
            sourceInstanceId: "tg-binding-1",
        });
        const { automation: tgAutomation } = await seedPresetBackedAutomationAndTrigger({
            accountId: accountA.id,
            presetId: presetA,
            endpointId: tgEndpoint.id,
            pluginId: "happier.channel.telegram",
            eventLocalId: "telegram-message",
            name: "TG Collision Check",
        });

        // Source 2 & 3: Two different GitHub installations sharing the SAME shared route!
        const ghSecret = "gh-shared-secret-collision-test";
        const ghRoute = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId: "opaque-gh-shared-collision",
                routingKind: "providerInstallation",
                verifierKind: "github_hmac_sha256_v1",
                operatorPluginId: "acme.github",
                operatorWebhookContributionId: "github-events",
                policyVersion: 1,
                enabled: true,
            },
        });
        await createInitialPluginWebhookCredentialV1({
            routeId: ghRoute.id,
            credentialVersionId: `cred-${randomUUID()}`,
            secret: ghSecret,
            now: NOW,
        });
        const ghEndpoint1 = await seedSharedGithubPresetEndpoint({
            routeId: ghRoute.id,
            accountId: accountA.id,
            presetId: presetA,
            installationId: "1001",
            sourceInstanceId: "gh-inst-1001",
        });
        const ghEndpoint2 = await seedSharedGithubPresetEndpoint({
            routeId: ghRoute.id,
            accountId: accountB.id,
            presetId: presetB,
            installationId: "2002",
            sourceInstanceId: "gh-inst-2002",
        });
        const { automation: ghAutomation1 } = await seedPresetBackedAutomationAndTrigger({
            accountId: accountA.id,
            presetId: presetA,
            endpointId: ghEndpoint1.id,
            pluginId: "acme.github",
            eventLocalId: "github-issue",
            name: "GH Inst 1001",
        });
        const { automation: ghAutomation2 } = await seedPresetBackedAutomationAndTrigger({
            accountId: accountB.id,
            presetId: presetB,
            endpointId: ghEndpoint2.id,
            pluginId: "acme.github",
            eventLocalId: "github-issue",
            name: "GH Inst 2002",
        });

        // Deliver the exact same delivery ID ("77777") to all three sources!
        const tgBody = new TextEncoder().encode(JSON.stringify({
            update_id: Number(sharedDeliveryId),
            message: {
                message_id: 1,
                date: 1796320000,
                chat: { id: 101, type: "private" },
                from: { id: 555, is_bot: false, first_name: "Ada" },
                text: "hello",
            },
        }));
        const tgResult = await ingestPluginWebhookV1({
            opaqueRouteId: tgRoute.opaqueRouteId,
            rawBody: tgBody,
            headers: {
                "content-type": "application/json",
                "x-telegram-bot-api-secret-token": tgSecret,
            },
            now: NOW,
        });

        const ghBody1 = new TextEncoder().encode(JSON.stringify({ installation: { id: 1001 }, action: "opened" }));
        const ghResult1 = await ingestPluginWebhookV1({
            opaqueRouteId: ghRoute.opaqueRouteId,
            rawBody: ghBody1,
            headers: {
                "content-type": "application/json",
                "x-github-event": "issues",
                "x-github-delivery": sharedDeliveryId,
                "x-hub-signature-256": signGithubBody(ghSecret, ghBody1),
            },
            now: NOW,
        });

        const ghBody2 = new TextEncoder().encode(JSON.stringify({ installation: { id: 2002 }, action: "opened" }));
        const ghResult2 = await ingestPluginWebhookV1({
            opaqueRouteId: ghRoute.opaqueRouteId,
            rawBody: ghBody2,
            headers: {
                "content-type": "application/json",
                "x-github-event": "issues",
                "x-github-delivery": sharedDeliveryId,
                "x-hub-signature-256": signGithubBody(ghSecret, ghBody2),
            },
            now: NOW,
        });

        expect(tgResult).toMatchObject({ kind: "accepted", duplicate: false });
        expect(ghResult1).toMatchObject({ kind: "accepted", duplicate: false });
        expect(ghResult2).toMatchObject({ kind: "accepted", duplicate: false });

        const [tgRuns, ghRuns1, ghRuns2] = await Promise.all([
            db.automationRun.findMany({ where: { automationId: tgAutomation.id } }),
            db.automationRun.findMany({ where: { automationId: ghAutomation1.id } }),
            db.automationRun.findMany({ where: { automationId: ghAutomation2.id } }),
        ]);
        expect(tgRuns).toHaveLength(1);
        expect(ghRuns1).toHaveLength(1);
        expect(ghRuns2).toHaveLength(1);
        expect(new Set([tgRuns[0]!.occurrenceKey, ghRuns1[0]!.occurrenceKey, ghRuns2[0]!.occurrenceKey]).size).toBe(3);
    });

    it("fails closed on unverified signatures, cross-tenant event admission, and controllerless preset with no matching trigger", async () => {
        const accountA = await db.account.create({ data: { encryptionMode: "plain" } });
        const accountB = await db.account.create({ data: { encryptionMode: "plain" } });
        const presetA = randomUUID();
        await seedHostedPreset(accountA.id, presetA);

        const secret = "tg-secret-fail-closed";
        const { route, endpoint } = await seedTelegramPresetEndpoint({
            accountId: accountA.id,
            presetId: presetA,
            opaqueRouteId: "opaque-tg-fail-closed",
            secret,
            sourceInstanceId: "tg-fail-closed",
        });

        const rawBody = new TextEncoder().encode(JSON.stringify({
            update_id: 50001,
            message: {
                message_id: 1,
                date: 1796320000,
                chat: { id: 101, type: "private" },
                from: { id: 555, is_bot: false, first_name: "Ada" },
                text: "bad sig",
            },
        }));

        // 1. Unverified signature rejected before touching DB.
        const unverified = await ingestPluginWebhookV1({
            opaqueRouteId: route.opaqueRouteId,
            rawBody,
            headers: {
                "content-type": "application/json",
                "x-telegram-bot-api-secret-token": "wrong-secret",
            },
            now: NOW,
        });
        expect(unverified).toEqual({ kind: "rejected", statusCode: 401, code: "unauthorized" });
        expect(await db.pluginWebhookDelivery.count()).toBe(0);
        expect(await db.automationRun.count()).toBe(0);

        // 2. Controllerless preset with NO matching durablePush trigger rolls back cleanly (zero orphaned delivery, zero debit).
        const noTrigger = await ingestPluginWebhookV1({
            opaqueRouteId: route.opaqueRouteId,
            rawBody,
            headers: {
                "content-type": "application/json",
                "x-telegram-bot-api-secret-token": secret,
            },
            now: NOW,
        });
        expect(noTrigger).toEqual({ kind: "rejected", statusCode: 503, code: "unavailable" });
        expect(await db.pluginWebhookDelivery.count()).toBe(0);
        expect(await db.hostedUsageBucket.count()).toBe(0);

        // 3. Seed trigger, admit legitimately on accountA, then verify cross-tenant & forged calls to admitAutomationEventV1 fail closed.
        await seedPresetBackedAutomationAndTrigger({
            accountId: accountA.id,
            presetId: presetA,
            endpointId: endpoint.id,
            pluginId: "happier.channel.telegram",
            eventLocalId: "telegram-message",
            name: "Tenant A Trigger",
        });
        const accepted = await ingestPluginWebhookV1({
            opaqueRouteId: route.opaqueRouteId,
            rawBody,
            headers: {
                "content-type": "application/json",
                "x-telegram-bot-api-secret-token": secret,
            },
            now: NOW,
        });
        expect(accepted).toMatchObject({ kind: "accepted", duplicate: false });
        if (accepted.kind !== "accepted") throw new Error("Expected accepted");
        const delivery = await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: accepted.deliveryId } });

        const crossTenant = await admitAutomationEventV1({
            kind: "verifiedWebhookIngress",
            accountId: accountB.id,
            delivery: {
                deliveryId: delivery.id,
                providerDeliveryId: "50001",
                deliveryIdentityDigest: delivery.deliveryIdentityDigest,
                endpointId: endpoint.id,
                routeId: route.id,
                pluginId: "happier.channel.telegram",
                verifierKind: "telegram_secret_token_v1",
                providerInstallationId: null,
                sourceInstanceId: "tg-fail-closed",
                receivedAt: NOW,
            },
        });
        expect(crossTenant).toEqual({ kind: "refused", reason: "deliveryUnverified" });

        const forged = await admitAutomationEventV1({
            kind: "verifiedWebhookIngress",
            accountId: accountA.id,
            delivery: {
                deliveryId: "forged-delivery-id",
                providerDeliveryId: "50001",
                deliveryIdentityDigest: "f".repeat(64),
                endpointId: endpoint.id,
                routeId: route.id,
                pluginId: "happier.channel.telegram",
                verifierKind: "telegram_secret_token_v1",
                providerInstallationId: null,
                sourceInstanceId: "tg-fail-closed",
                receivedAt: NOW,
            },
        });
        expect(forged).toEqual({ kind: "refused", reason: "deliveryUnverified" });
        expect(await db.automationRun.count()).toBe(1);
    });
});

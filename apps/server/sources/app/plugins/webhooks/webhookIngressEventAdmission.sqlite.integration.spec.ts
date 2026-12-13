import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import { AutomationSourceSelectorIdV1Schema } from "@happier-dev/protocol/automations/automationEventJsonBoundsV1";
import { formatPluginWebhookEndpointIdV1 } from "@happier-dev/protocol/plugins/webhooks/endpointV1";

import { machinesRoutes } from "@/app/api/routes/machines/machinesRoutes";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { admitAutomationEventV1 } from "@/app/automations/automationEventAdmissionService";
import { subscribeHostedPresetWake } from "@/app/automations/automationScheduleWake";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { recordPluginWebhookAutomationReply } from "./automationCustody";
import { createInitialPluginWebhookCredentialV1 } from "./credentialStore";
import { createVerifiedWebhookIngressEventDedupeKeyV1 } from "./deliveryIdentity";
import { ingestPluginWebhookV1 } from "./ingest";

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
            webhookContributionId: "telegram-updates",
            handlerActionId: "handle-update",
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
            targetPluginVersion: "1.0.0",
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
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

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

    it("admits a controllerless preset-backed Telegram delivery via admitAutomationEventV1, replays idempotently, and settles reply on the existing delivery record", async () => {
        Object.assign(process.env, { HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: "10" });
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const presetId = randomUUID();
        await seedHostedPreset(account.id, presetId);
        // Zero machines exist — every user device and controller daemon is offline.
        expect(await db.machine.count()).toBe(0);

        const secret = "tg-secret-token-offline-1";
        const { route, endpoint } = await seedTelegramPresetEndpoint({
            accountId: account.id,
            presetId,
            opaqueRouteId: "opaque-tg-offline-1",
            secret,
            sourceInstanceId: "telegram-chat-101",
        });
        const { automation } = await seedPresetBackedAutomationAndTrigger({
            accountId: account.id,
            presetId,
            endpointId: endpoint.id,
            pluginId: "happier.channel.telegram",
            eventLocalId: "telegram-message",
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
                    from: { id: 555, is_bot: false, first_name: "Ada" },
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
                now: NOW,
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
                now: NOW,
            });
            expect(replay).toEqual({ kind: "accepted", duplicate: true, deliveryId: first.deliveryId });
            expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
            const usage = await db.hostedUsageBucket.findUnique({
                where: {
                    ownerKind_ownerId_period_metric: {
                        ownerKind: "account",
                        ownerId: account.id,
                        period: "2026-08",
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
                    sourceInstanceId: "telegram-chat-101",
                    receivedAt: NOW,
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
                    sourceInstanceId: "telegram-chat-101",
                    providerDeliveryId: "90001",
                }),
            });

            await expect(db.automationTriggerDisposition.findMany({
                where: { automationId: automation.id },
                select: { triggerId: true, runId: true, disposition: true },
            })).resolves.toEqual([{ triggerId: run.triggerId, runId: run.id, disposition: null }]);

            // Reply settlement reuses the existing PluginWebhookDelivery record (zero new tables).
            const enrolledMachine = await db.machine.create({
                data: {
                    id: "enrolled-preset-machine-1",
                    accountId: account.id,
                    installationId: "enrolled-preset-inst-1",
                    metadata: "{}",
                },
                select: { id: true, installationId: true },
            });
            await db.automationRun.update({
                where: { id: run.id },
                data: {
                    state: "succeeded",
                    claimedByMachineId: enrolledMachine.id,
                    finishedAt: new Date(NOW.getTime() + 5_000),
                },
            });

            // Cross-tenant and wrong-machine settlement must fail closed.
            const otherAccount = await db.account.create({ data: { encryptionMode: "plain" } });
            await recordPluginWebhookAutomationReply({
                accountId: otherAccount.id,
                machineId: enrolledMachine.id,
                machineInstallationId: enrolledMachine.installationId!,
                runId: run.id,
                handoffId: "handoff-unused",
                now: new Date(NOW.getTime() + 6_000),
            });
            await recordPluginWebhookAutomationReply({
                accountId: account.id,
                machineId: "wrong-machine-id",
                machineInstallationId: "wrong-inst-id",
                runId: run.id,
                handoffId: "handoff-unused",
                now: new Date(NOW.getTime() + 6_000),
            });
            expect((await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).repliedAt).toBeNull();

            // Authorized enrolled machine settles reply on the exact existing delivery record.
            const repliedAt = new Date(NOW.getTime() + 7_000);
            await recordPluginWebhookAutomationReply({
                accountId: account.id,
                machineId: enrolledMachine.id,
                machineInstallationId: enrolledMachine.installationId!,
                runId: run.id,
                handoffId: "handoff-unused",
                now: repliedAt,
            });
            const settledDelivery = await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } });
            expect(settledDelivery.repliedAt?.getTime()).toBe(repliedAt.getTime());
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

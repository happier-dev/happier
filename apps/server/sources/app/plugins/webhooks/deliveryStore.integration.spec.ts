import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { ConversationNormalizedIngressV1Schema } from '@happier-dev/channels-protocol/v1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createPrivateWebhookSigningInputV1, HOME_PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1, SignedPrivateWebhookCredentialV1Schema } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1 } from "@happier-dev/protocol/plugins/webhooks/statusV1";

import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker, registerPrivateBrokerCredential } from '@/app/deployments/privateBroker/privateDeploymentBroker';

import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { managedGithubEndpointKey, retargetPluginWebhookEndpointV1, revokePluginWebhookEndpointV1 } from './endpointStore';
import { removeUnusedManagedRepositoryWebhook } from './removeUnusedManagedRepositoryWebhook';
import { updateAutomationTrigger } from '@/app/automations/automationCrudService';
import { removeAdmittedDeploymentEnvironmentInTx } from '@/app/deployments/deploymentDispositionService';
import { sourceFromRow } from '@/app/projects/sources/projectSourceService';
import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import { GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/event-setup-result';
import { createHmac } from "node:crypto";
import { createFetchPluginHttpRuntime } from "@happier-dev/cli-common/plugins/http";
import type { JsonValue, PluginInvocationContext } from "@happier-dev/plugin-sdk";
import { createPluginTestkit } from "@happier-dev/plugin-sdk/testing";
import * as emailPlugin from "@happier-dev/plugins-channel-email";
import { EMAIL_CHANNEL_ACTION_IDS, EMAIL_RESEND_WEBHOOK_ID } from "../../../../../../packages/plugins/channel-email/src/constants";
import { CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1, conversationConnectionWebhookSourceInstanceIdV1 } from "../../../../../../packages/channels-protocol/src/v1";
import { mutateQualifiedConnectedServiceCredential } from "@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository";
import { registerSavedSecretResourceRoutes } from "@/app/api/routes/account/registerSavedSecretResourceRoutes";
import { HAPPIER_CLOUD_TERMS_VERSION } from "@happier-dev/protocol/auth/hostedTermsAcceptance";
import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import tweetnacl from "tweetnacl";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { registerPluginWebhookIngressRoute } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute";
import { registerDiscordSharedInstallationOAuthRoutes } from "@/app/api/routes/plugins/webhooks/registerDiscordSharedInstallationOAuthRoutes";
import { registerPluginWebhookEndpointRoutes } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookEndpointRoutes";
import { registerSlackSharedInstallationOAuthRoutes } from "@/app/api/routes/plugins/webhooks/registerSlackSharedInstallationOAuthRoutes";
import { createHomeGitHubAppRegistration, updateHomeGitHubAppRegistration } from "@/app/integrations/github/githubManagedAppLifecycle";
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, SLACK_APP_WEBHOOK_CONTRIBUTION_V1 } from "@happier-dev/protocol/plugins/contributions/webhooks";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { readManagedWakeTargets } from "@/app/machines/managed/managedWake";
import { HOME_CHANNEL_APP_RETURN_PARAMS_V1, type PluginWebhookVerifierV1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { DiscordHomeBotInstallationV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import {
    PluginWebhookActionHttpPathsV1,
    PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema,
    type PluginWebhookDiscordInstallationScopeV1,
    type PluginWebhookDiscordRequestV1,
} from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import type { HttpService, PluginWebSocketConnection } from '@happier-dev/cli-common/plugins/http';
import { PLUGIN_MANIFEST as DISCORD_MANIFEST } from '@happier-dev/plugins-channel-discord/manifest';
import { DISCORD_HOME_GATEWAY_CONTRIBUTION } from '@happier-dev/plugins-channel-discord/home-gateway';

import { eventRouter } from "@/app/events/connectionEventRouter";
import { readDiscordChannelEndpointId } from "../../../../../../packages/plugins/channel-discord/src/discordPluginConstants";

import {
    decodeBase64,
    normalizePluginReleaseFactsV1,
    openBoxBundle,
    PluginWebhookDeliveryContentV1Schema,
    signAccountContentKeyBindingV1,
    StoredPluginWebhookDeliveryContentV1Schema,
    type PluginWebhookDeliveryContentV1,
} from "@happier-dev/protocol";
import { db, getActivePrismaRuntime } from "@/storage/db";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import { SavedSecretResourceStoredContentV1Schema } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { readAccountSealRecipientInTx } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

import {
    admitPluginWebhookDeliveryV1,
    movePendingPluginWebhookDeliveriesV1,
} from "./deliveryStore";
import { createPluginWebhookDeliveryIdentityDigestV1 } from "./deliveryIdentity";
import { ingestPluginWebhookV1, type PluginWebhookIngestDependenciesV1 } from "./ingest";
import { slackProviderInstallationIdV1 } from "./routingKind";
import { startHomeDiscordGateway } from "./homeDiscordGateway";
import { answerHomeDiscordRequestV1 } from "./homeDiscordRequest";
import { ensureDiscordGatewayWebhookRouteV1 } from "./routeStore";
import { authorizeSharedInstallationV1 } from "./sharedInstallationAuthorization";
import { createPluginWebhookStoredEnvelopeV1 } from "./storedEnvelope";
import { emitPluginWebhookDeliveryCommittedWakeV1 } from "./wake";
import { createInitialPluginWebhookCredentialV1, rotatePluginWebhookCredentialV1 } from "./credentialStore";
import { claimPluginWebhookDeliveryV1 } from "./claimStore";
import { discardPluginWebhookDeliveryV1, purgeExpiredPluginWebhookDeliveriesV1 } from "./retention";

const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");

const NOW = new Date("2026-08-10T00:00:00.000Z");
const SERVER_IDENTITY_ID = "srv_webhookDeliveryStore1";
const CONTENT: PluginWebhookDeliveryContentV1 = {
    v: 1,
    receivedAtMs: NOW.getTime(),
    contentType: "application/json",
    headers: [{ name: "x-github-event", value: "issues" }],
    rawBodyBytes: 2,
    rawBodyBase64: "e30=",
    verified: {
        verifier: "github_hmac_sha256_v1",
        providerDeliveryId: "provider-delivery-1",
        eventType: "issues",
        credentialVersionId: "credential-1",
    },
};

async function plainStoredEnvelope() {
    const stored = await createPluginWebhookStoredEnvelopeV1({
        recipient: { kind: "plain" },
        content: CONTENT,
    });
    if (!stored.ok) throw new Error("Expected a plain stored webhook envelope");
    return stored;
}
const PLAIN_STORED = await plainStoredEnvelope();
const RELEASE_FACTS = normalizePluginReleaseFactsV1({
    ref: { pluginId: "acme.github", version: "1.0.0" },
    archiveDigestSha256: `sha256:${"a".repeat(64)}`,
    normalizedManifest: {
        schemaVersion: 2,
        id: "acme.github",
        version: "1.0.0",
        displayName: "GitHub",
        engines: { happier: "^1.0.0" },
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: "./dist/index.js" },
        contributes: {
            actions: [{
                id: "handle-webhook",
                title: "Handle webhook",
                scopes: ["global"],
                surfaces: ["plugin"],
                dangerLevel: "safe",
                execution: { target: "daemon" },
            }],
            webhooks: [{
                id: "github-events",
                title: "GitHub events",
                verifier: { kind: "github_hmac_sha256_v1", routing: "accountEndpoint" },
                handlerAction: { localId: "handle-webhook" },
            }],
        },
    },
    collectionContracts: [],
    uiSlots: [],
    packageAssetArchive: {
        archiveDigestSha256: `sha256:${"d".repeat(64)}`,
        resources: [],
    },
});

describe("plugin webhook durable delivery admission", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-plugin-webhook-delivery-store-",
            initAuth: false,
            initEncrypt: true,
            sqliteConnectionLimit: 2,
            env: { HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        harness?.resetEnv();
        await harness?.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationEventCatalogState.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.deploymentEnvironment.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.hostedUsageBucket.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.savedSecretResource.deleteMany(),
            () => db.gitHubAppRegistration.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedCurrentTarget(
        verifierKind: PluginWebhookVerifierV1['kind'] = "github_hmac_sha256_v1",
        email = false,
    ) {
        const pluginId = email ? "happier.channel.email" : "acme.github";
        const contributionId = email ? EMAIL_RESEND_WEBHOOK_ID : "github-events";
        const handlerActionId = email ? EMAIL_CHANNEL_ACTION_IDS.resendWebhook : "handle-webhook";
        const account = await db.account.create({
            data: { id: "account-delivery", publicKey: null, encryptionMode: "plain" },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: account.id,
                pluginId,
                desiredVersion: "1.0.0",
                enabled: true,
                writableCollections: [],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: account.id,
                pluginId,
                version: "1.0.0",
                archiveDigestSha256: RELEASE_FACTS.archiveDigestSha256,
                normalizedManifest: {
                    ...RELEASE_FACTS.normalizedManifest,
                    id: pluginId,
                    contributes: {
                        ...RELEASE_FACTS.normalizedManifest.contributes,
                        webhooks: [{
                            id: contributionId, title: "Provider events",
                            verifier: { kind: verifierKind, routing: "accountEndpoint" },
                            handlerAction: { localId: handlerActionId },
                        }],
                    },
                },
                collectionContracts: RELEASE_FACTS.collectionContracts,
                uiSlots: RELEASE_FACTS.uiSlots,
                packageAssetArchive: RELEASE_FACTS.packageAssetArchive,
            },
        });
        await db.machine.create({
            data: {
                id: "machine-1",
                accountId: account.id,
                metadata: "{}",
                installationId: "installation-1",
                pluginMaterializationRevision: 1n,
                operationProtocolCapabilities: {
                    pluginWebhookClaim: { protocolVersions: [1] },
                },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: account.id,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: "machine-1",
                materializationId: "materialization-1",
                pluginId,
                version: "1.0.0",
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: RELEASE_FACTS.archiveDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: NOW,
            },
        });
        const route = await db.pluginWebhookRoute.create({
            data: {
                id: "route-delivery",
                opaqueRouteId: "opaque-delivery",
                verifierKind,
                routingKind: "accountEndpoint",
            },
        });
        // Durable admission rechecks that the verified request's credential is
        // still one this route accepts, so the fixture must own the credential
        // version `admissionParams()` presents.
        const currentCredential = await db.pluginWebhookCredential.create({
            data: {
                routeId: route.id,
                credentialVersionId: "credential-1",
                verifierKind,
                encryptedSecret: new Uint8Array([1]),
                state: "current",
            },
        });
        const endpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
                accountId: account.id,
                pluginId,
                webhookContributionId: contributionId,
                handlerActionId,
                sourceInstanceId: "source-1",
                ensureIdempotencyKey: "idempotency-delivery-0001",
                ensureRequestFingerprint: "a".repeat(64),
                setupKind: "accountEndpointV1",
                routeId: route.id,
                routingKind: "accountEndpoint",
                targetMachineId: "machine-1",
                targetMachineInstallationId: "installation-1",
                targetMaterializationId: "materialization-1",
                targetPluginVersion: "1.0.0",
            },
        });
        await db.pluginWebhookRoute.update({
            where: { id: route.id },
            data: { accountEndpointId: endpoint.id, currentCredentialId: currentCredential.id },
        });
        return { account, route, endpoint };
    }

    async function seedStoppedWakeTarget(accountId: string, wakeEnabled = true, power: "stopped" | "suspended" = "stopped") {
        const controller = { machineId: "machine-controller", installationId: "installation-controller" };
        await db.machine.create({ data: {
            accountId: accountId, id: controller.machineId, installationId: controller.installationId, metadata: "{}",
        } });
        const managed = await db.managedMachine.create({ data: {
            custodianAccountId: accountId, homeId: SERVER_IDENTITY_ID,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            enrolledMachineId: "machine-1", allocation: "bound", creationState: "active",
            admittedActionRequestId: randomUUID(), admittedInput: {},
            launch: { provider: { pluginId: "fixture.compute", localId: "vm" }, schemaVersion: 1, name: "Retained", choices: {} },
            resource: { contributionRef: { pluginId: "fixture.compute", localId: "vm" }, schemaVersion: 1, value: {} },
            desired: "stop", retention: { kind: "until-delete" }, wakeOnAcceptedMessage: wakeEnabled,
            observation: { observedAt: 1, availability: "present", power, storage: "retained" },
        } });
        return { controller, managed };
    }

    async function expectHostedDeliveryEffects(accountId: string, managedMachineId: string, admitted: number, wakes = admitted > 0) {
        expect(await db.pluginWebhookDelivery.count({ where: { accountId } })).toBe(admitted);
        const usage = await db.hostedUsageBucket.findMany({
            where: { ownerId: accountId, metric: "hosted_ingress_events" },
            select: { reserved: true, settled: true },
        });
        expect(usage).toEqual(admitted ? [{ reserved: 0, settled: admitted }] : []);
        const wake = await db.accountChange.findUnique({ where: { accountId_kind_entityId: {
            accountId, kind: "account", entityId: managedMachineId,
        } } });
        if (wakes) expect(wake).not.toBeNull();
        else expect(wake).toBeNull();
    }

    function deferredSignal() {
        let resolve!: () => void;
        const promise = new Promise<void>(fulfill => { resolve = fulfill; });
        return { promise, resolve };
    }

    it("admits and replies after a Discord channel refusal, preserving sender, installation epoch, and tenant quota", async () => {
        const { account } = await seedCurrentTarget();
        const { managed } = await seedStoppedWakeTarget(account.id);
        const route = (await ensureDiscordGatewayWebhookRouteV1(DISCORD_HOME_GATEWAY_CONTRIBUTION))!;
        const contribution = DISCORD_MANIFEST.contributes!.webhooks!.find(({ id }) => id === DISCORD_HOME_GATEWAY_CONTRIBUTION.localId)!;
        const { pluginId } = DISCORD_HOME_GATEWAY_CONTRIBUTION;
        const version = DISCORD_MANIFEST.version;
        const applicationId = "144000000000000000";
        const channelId = "144000000000000001";
        const guildId = "144000000000000002";
        const wrongChannelId = "144000000000000003";
        const threadId = "144000000000000017";
        const unrelatedThreadId = "144000000000000018";
        const refusedGuildId = "144000000000000021";
        const refusedChannelId = "144000000000000022";
        const refusedMessageId = "144000000000000023";
        const providerMessageId = "144000000000000004";
        const botUserId = "144000000000000005";
        const authorId = "144000000000000006";
        const directChannelId = "144000000000000010";
        const directMessageId = "144000000000000011";
        const overQuotaMessageId = "144000000000000015";
        const directAccount = await db.account.create({ data: { id: "account-discord-direct", publicKey: null, encryptionMode: "plain" } });
        const joinedAt = "2026-08-01T10:00:00.001000+00:00";
        const scope = { kind: "guildChannel", guildId, channelId } as const;
        const authorizedScope = { ...scope, guildJoinedAtMs: Date.parse(joinedAt) };
        await db.accountPluginIntent.updateMany({ where: { accountId: account.id }, data: { pluginId, desiredVersion: version } });
        await db.accountPluginRelease.updateMany({ where: { accountId: account.id }, data: {
            pluginId, version, normalizedManifest: DISCORD_MANIFEST,
        } });
        await db.pluginMachineMaterialization.updateMany({ where: { accountId: account.id }, data: { pluginId, version } });
        await db.accountPluginIntent.create({ data: {
            accountId: directAccount.id, pluginId, desiredVersion: version, enabled: true, writableCollections: [],
        } });
        await db.accountPluginRelease.create({ data: {
            accountId: directAccount.id, pluginId, version, normalizedManifest: DISCORD_MANIFEST,
            archiveDigestSha256: RELEASE_FACTS.archiveDigestSha256, collectionContracts: RELEASE_FACTS.collectionContracts,
            uiSlots: RELEASE_FACTS.uiSlots, packageAssetArchive: RELEASE_FACTS.packageAssetArchive,
        } });
        await seedAdditionalTarget("machine-direct", "installation-direct", "materialization-direct", {
            accountId: directAccount.id, pluginId, version,
        });
        const message = (s: number, id: string, targetChannelId: string, senderId = authorId, targetGuildId = guildId) => ({
            op: 0, s, t: "MESSAGE_CREATE",
            d: { id, channel_id: targetChannelId, guild_id: targetGuildId, timestamp: "2026-08-10T00:00:00.000Z",
                type: 0, content: `<@${botUserId}> hello`, author: { id: senderId, bot: false }, mentions: [{ id: botUserId }] },
        });
        const routingPolicy = { kind: "discordSenderAllowListV1", allowedSenderIds: [authorId] };
        const beforeConfiguredRefusal = deferredSignal();
        const beforeAccepted = deferredSignal();
        const unrelatedChecked = deferredSignal();
        const configured = deferredSignal();
        const allowDelivery = deferredSignal();
        const frames = [
            { op: 10, d: { heartbeat_interval: 60_000 } },
            { op: 0, s: 1, t: "READY", d: { session_id: "discord-fixture", resume_gateway_url: "wss://gateway.discord.gg" } },
            { op: 0, s: 2, t: "GUILD_CREATE", d: { id: refusedGuildId, joined_at: joinedAt } },
            message(3, refusedMessageId, refusedChannelId, authorId, refusedGuildId),
            { op: 0, s: 4, t: "GUILD_CREATE", d: { id: guildId, joined_at: joinedAt } },
            message(5, "144000000000000007", unrelatedThreadId),
            message(6, "144000000000000020", unrelatedThreadId),
            message(7, "144000000000000012", threadId, "144000000000000013"),
            message(8, "144000000000000014", threadId, "144000000000000013"),
            message(9, providerMessageId, threadId), message(10, providerMessageId, threadId),
            message(11, overQuotaMessageId, threadId),
            { op: 0, s: 12, t: "GUILD_DELETE", d: { id: guildId } },
            { op: 0, s: 13, t: "GUILD_CREATE", d: { id: guildId, joined_at: "2026-08-02T10:00:00.001000+00:00" } },
            message(14, "144000000000000008", threadId), message(15, "144000000000000009", threadId),
            { op: 0, s: 16, t: "MESSAGE_CREATE", d: { id: directMessageId, channel_id: directChannelId,
                timestamp: "2026-08-10T00:00:00.000Z", type: 0, content: "hello in DM", author: { id: authorId, bot: false }, mentions: [] } },
        ];
        const close = { kind: "local", code: 4_000, wasClean: true } as const;
        let resolveClosed!: (value: typeof close) => void;
        const closed = new Promise<typeof close>(resolve => { resolveClosed = resolve; });
        let draining = false;
        const socket: PluginWebSocketConnection = {
            url: "wss://gateway.discord.gg/?v=10&encoding=json", protocol: "", closed,
            send: vi.fn(async () => undefined),
            async receive() {
                const frame = frames.shift();
                // Deliver the next guild only after the refused channel lookup has settled.
                if (frame?.s === 4) await setImmediate();
                if (frame) return { kind: "text", text: JSON.stringify(frame) };
                draining = true;
                return { kind: "closed", close: await closed };
            },
            close: vi.fn(() => resolveClosed(close)),
            async dispose() { resolveClosed(close); },
        };
        let guildChannelLookups = 0;
        let unrelatedThreadLookups = 0;
        const request = vi.fn<HttpService["request"]>(async ({ url }) => {
            const path = new URL(url).pathname.replace("/api/v10", "");
            if (path === `/channels/${refusedChannelId}`) {
                return { status: 403, finalUrl: url, headers: { "content-type": "application/json" },
                    body: new TextEncoder().encode(JSON.stringify({ code: 50001, message: "Missing Access" })) };
            }
            // The second lookup means the first unrelated mention has already passed through admission.
            if (path === `/channels/${unrelatedThreadId}`) {
                await configured.promise;
                if (++unrelatedThreadLookups === 2) unrelatedChecked.resolve();
            }
            // Lookups for this channel are serialized with delivery admission.
            if (path === `/channels/${threadId}`) {
                guildChannelLookups++;
                if (guildChannelLookups === 2) {
                    beforeConfiguredRefusal.resolve();
                    await configured.promise;
                }
                if (guildChannelLookups === 3) {
                    beforeAccepted.resolve();
                    await allowDelivery.promise;
                }
                if (guildChannelLookups === 6) {
                    // The over-quota message has finished. Give the first post-rejoin mention room to be admitted.
                    harness!.resetEnv({ ...env, HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: "2" });
                }
            }
            const responses: Record<string, unknown> = {
                "/oauth2/applications/@me": { id: applicationId, flags: 0 },
                "/users/@me": { id: botUserId, bot: true, username: "Happier" },
                "/gateway/bot": { url: "wss://gateway.discord.gg",
                    session_start_limit: { total: 1_000, remaining: 1_000, reset_after: 86_400_000, max_concurrency: 1 } },
                [`/channels/${channelId}`]: { id: channelId, guild_id: guildId, type: 0 },
                [`/channels/${threadId}`]: { id: threadId, guild_id: guildId, type: 11, parent_id: channelId },
                [`/channels/${unrelatedThreadId}`]: { id: unrelatedThreadId, guild_id: guildId, type: 11, parent_id: wrongChannelId },
                [`/channels/${directChannelId}`]: { id: directChannelId, type: 1, recipients: [{ id: authorId }] },
                [`/guilds/${guildId}/members/${botUserId}`]: { user: { id: botUserId }, roles: [], joined_at: joinedAt },
            };
            return { status: path in responses ? 200 : 404, finalUrl: url, headers: { "content-type": "application/json" },
                body: new TextEncoder().encode(JSON.stringify(responses[path] ?? {})) };
        });
        const openWebSocket = vi.fn<HttpService["openWebSocket"]>(async (_input, options) => {
            options?.signal?.addEventListener("abort", () => socket.close(), { once: true });
            return socket;
        });
        const http = { request, openWebSocket };
        const env = {
            HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            HAPPIER_ALWAYS_ON_DISCORD_APPLICATION_ID: applicationId, HAPPIER_ALWAYS_ON_DISCORD_BOT_TOKEN: "fixture-token",
            HAPPIER_ALWAYS_ON_DISCORD_CLIENT_SECRET: "fixture-client-secret", HAPPIER_PUBLIC_SERVER_URL: "https://happier.example",
        };
        harness!.resetEnv({ ...env, HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: "1" });
        vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
        try {
            expect(startHomeDiscordGateway({ env: {}, role: "worker", http })).toBeNull();
            expect(startHomeDiscordGateway({ env, role: "api", http })).toBeNull();
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
        expect(request).not.toHaveBeenCalled();
        expect(openWebSocket).not.toHaveBeenCalled();
        const { opaqueRouteId } = await db.pluginWebhookRoute.findUniqueOrThrow({ where: { id: route.routeId } });
        const app = createAuthenticatedTestApp();
        let providerAuthorizes = false;
        let installerReadable = true;
        registerDiscordSharedInstallationOAuthRoutes(app, { env, request: async (target, init) => {
            const url = new URL(target instanceof Request ? target.url : target);
            if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-user-token", token_type: "Bearer" });
            if (url.pathname.endsWith("/users/@me/guilds")) return Response.json([{ id: guildId, owner: providerAuthorizes, permissions: "0" }]);
            if (url.pathname.endsWith("/users/@me") && new Headers(init?.headers).get("authorization") === "Bearer fixture-user-token") {
                return installerReadable
                    ? Response.json({ id: authorId, bot: false })
                    : new Response(null, { status: 503 });
            }
            expect(new Headers(init?.headers).get("authorization")).toBe("Bot fixture-token");
            const result = await request({ url: url.href, method: "GET", redirect: "error" });
            return new Response(Uint8Array.from(result.body), { status: result.status, headers: result.headers });
        } });
        registerPluginWebhookEndpointRoutes(app, undefined, env, { authorizeSharedInstallation: authorizeSharedInstallationV1 });
        registerPluginWebhookIngressRoute(app, { env, distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) } });
        let endpointId: string;
        let directEndpointId: string;
        try {
            const authorize = async (target: typeof scope | { kind: "directMessage" }, accountId: string) => {
                const start = await app.inject({ method: "POST", url: "/v1/plugins/webhooks/discord/install",
                    headers: { "x-test-user-id": accountId }, payload: target });
                expect(start.statusCode).toBe(200);
                const authorizeUrl = new URL(start.json().authorizeUrl);
                const callback = new URL(authorizeUrl.searchParams.get("redirect_uri")!);
                callback.searchParams.set("state", authorizeUrl.searchParams.get("state")!);
                callback.searchParams.set("code", "fixture-code");
                const url = callback.pathname + callback.search;
                return { url, response: await app.inject({ method: "GET", url }) };
            };
            // Whatever Discord says, the person lands back in the app, which tells them.
            const returned = (response: { statusCode: number; headers: { location?: string } }) => {
                expect(response.statusCode).toBe(302);
                const { pathname, searchParams } = new URL(response.headers.location!);
                expect(pathname.endsWith("/oauth/discord")).toBe(true);
                return { installation: searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation), error: searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error) };
            };
            const cancelled = await app.inject({ method: "POST", url: "/v1/plugins/webhooks/discord/install",
                headers: { "x-test-user-id": account.id }, payload: scope });
            const cancelledState = new URL(cancelled.json().authorizeUrl).searchParams.get("state")!;
            expect(returned(await app.inject({ method: "GET",
                url: `/v1/plugins/webhooks/discord/callback?state=${cancelledState}&error=access_denied` }))).toEqual({ installation: null, error: "access_denied" });
            expect(returned((await authorize(scope, account.id)).response)).toEqual({ installation: null, error: "installation_conflict" });
            providerAuthorizes = true;
            const { url, response: authorized } = await authorize(scope, account.id);
            expect(returned(await app.inject({ method: "GET", url }))).toEqual({ installation: null, error: "installation_conflict" });
            const approved = (response: Parameters<typeof returned>[0]) => {
                const { installation, error } = returned(response);
                expect(error).toBeNull();
                return DiscordHomeBotInstallationV1Schema.parse(JSON.parse(installation!));
            };
            const { installationAuthorizationRef: ref, ...approvedPlace } = approved(authorized);
            expect(approvedPlace).toEqual({ applicationId, scope: authorizedScope });
            const ensure = (target: PluginWebhookDiscordInstallationScopeV1, installationAuthorizationRef: string | null, accountId: string) => app.inject({
                method: "POST", url: PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.ensure"], headers: { "x-test-user-id": accountId },
                payload: {
                    webhookContribution: { pluginId, localId: contribution.id },
                    targetMaterialization: accountId === directAccount.id
                        ? { machineId: "machine-direct", materializationId: "materialization-direct", pluginId }
                        : { machineId: "machine-1", materializationId: "materialization-1", pluginId },
                    sourceInstanceId: "channels.connection.discord-fixture",
                    setup: { kind: "discordSharedInstallationV1", applicationId, scope: target, installationAuthorizationRef },
                    idempotencyKey: "discord-gateway-fixture-ensure",
                },
            });
            const wrongScope = await ensure({ ...authorizedScope, channelId: wrongChannelId }, ref, account.id);
            expect(wrongScope.statusCode).toBe(403);
            expect(wrongScope.json()).toEqual({ error: "installation_conflict" });
            expect((await ensure({ ...authorizedScope, guildJoinedAtMs: authorizedScope.guildJoinedAtMs + 1 }, ref, account.id)).statusCode).toBe(403);
            expect((await ensure(authorizedScope, ref, directAccount.id)).statusCode).toBe(403);
            const ensured = await ensure(authorizedScope, ref, account.id);
            expect(ensured.statusCode).toBe(200);
            expect(ensured.json()).toMatchObject({ readiness: "ready" });
            endpointId = ensured.json().webhookEndpointId;
            await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpointId } }))
                .resolves.toMatchObject({ routingPolicy });
            installerReadable = false;
            expect(returned((await authorize(scope, account.id)).response)).toEqual({ installation: null, error: "installation_conflict" });
            installerReadable = true;
            // Observe an existing binding created before sender policies were mandatory at ingress.
            await db.pluginWebhookEndpoint.update({ where: { id: endpointId }, data: { routingPolicy: getActivePrismaRuntime().DbNull } });
            const { response: directAuthorization } = await authorize({ kind: "directMessage" }, directAccount.id);
            const direct = approved(directAuthorization);
            expect(direct.scope).toEqual({ kind: "directMessage", userId: authorId });
            const directEnsured = await ensure({ kind: "directMessage", userId: authorId }, direct.installationAuthorizationRef, directAccount.id);
            expect(directEnsured.statusCode).toBe(200);
            directEndpointId = directEnsured.json().webhookEndpointId;
            await expect(db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: directEndpointId } }))
                .resolves.toMatchObject({ routingPolicy });
            const response = await app.inject({ method: "POST", url: `/v1/plugins/webhooks/${opaqueRouteId}`,
                headers: { "content-type": "application/json" }, payload: message(2, providerMessageId, channelId) });
            expect(response.statusCode).toBe(404);
        } finally { await app.close(); }
        emitUpdate.mockClear();
        request.mockClear();
        const worker = startHomeDiscordGateway({ env, role: "worker", http })!;
        try {
            const firstOutcome = await Promise.race([
                closed.then(() => "socket closed"),
                beforeConfiguredRefusal.promise.then(() => "next server reached"),
            ]);
            expect(firstOutcome).toBe("next server reached");
            expect(request).toHaveBeenCalledWith(
                expect.objectContaining({ url: expect.stringContaining(`/channels/${refusedChannelId}`) }), expect.anything(),
            );
            await expectHostedDeliveryEffects(account.id, managed.id, 0);
            await db.pluginWebhookEndpoint.update({ where: { id: endpointId }, data: { routingPolicy } });
            configured.resolve();
            await Promise.all([beforeAccepted.promise, unrelatedChecked.promise]);
            await expectHostedDeliveryEffects(account.id, managed.id, 0);
            allowDelivery.resolve();
            await vi.waitFor(() => {
                expect(request).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining("/gateway/bot") }), expect.anything());
                expect(openWebSocket).toHaveBeenCalledOnce();
                expect(draining).toBe(true);
            });
            const deliveries = () => db.pluginWebhookDelivery.findMany({ where: { accountId: account.id } });
            await vi.waitFor(async () => {
                // Lookups for the same channel are serialized with delivery admission.
                expect(request.mock.calls.filter(([input]) => new URL(input.url).pathname.endsWith(`/channels/${threadId}`))).toHaveLength(7);
                expect(socket.close).not.toHaveBeenCalled();
                expect(await db.pluginWebhookDelivery.findMany({ orderBy: { accountId: "asc" } })).toMatchObject([
                    { accountId: account.id, endpointId, payload: { t: "plain", v: {
                        verified: { verifier: "discord_gateway_v1", providerDeliveryId: `discord:message:${providerMessageId}` },
                    } } },
                    { accountId: directAccount.id, endpointId: directEndpointId, payload: { t: "plain", v: {
                        verified: { verifier: "discord_gateway_v1", providerDeliveryId: `discord:message:${directMessageId}` },
                    } } },
                ]);
                expect(emitUpdate.mock.calls.filter(([update]) => update.userId === account.id
                    && update.recipientFilter?.type === "machine-only")).toEqual([
                    [expect.objectContaining({ recipientFilter: { type: "machine-only", machineId: "machine-1" } })],
                ]);
                expect(emitUpdate.mock.calls).toContainEqual([expect.objectContaining({ userId: directAccount.id,
                    recipientFilter: { type: "machine-only", machineId: "machine-direct" } })]);
                expect(request).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining(unrelatedThreadId) }), expect.anything());
            });
            await expectHostedDeliveryEffects(account.id, managed.id, 1);
            expect(openWebSocket).toHaveBeenCalledTimes(1);
            const identify = vi.mocked(socket.send).mock.calls
                .map(([frame]) => frame.kind === "text" ? JSON.parse(frame.text) : null)
                .find(frame => frame?.op === 2);
            expect(identify?.d).toBeDefined();
            expect(identify.d.shard).toBeUndefined();
            expect(identify.d.intents & (1 << 15)).toBe(0);
            const claim = await claimPluginWebhookDeliveryV1({ accountId: account.id, machine: {
                machineId: "machine-1", machineInstallationId: "installation-1",
            } });
            expect(claim).toMatchObject({ kind: "delivery", deliveryId: (await deliveries())[0]?.id });
            if (claim.kind !== "delivery") throw new Error("Expected the enrolled installation to claim the thread mention");
            function readObservation(storedEnvelope: unknown) {
                const envelope = StoredPluginWebhookDeliveryContentV1Schema.parse(storedEnvelope);
                if (envelope.t !== "plain") throw new Error("Expected the plaintext Account's delivery");
                const normalized = ConversationNormalizedIngressV1Schema.parse(
                    JSON.parse(new TextDecoder().decode(decodeBase64(envelope.v.rawBodyBase64, "base64"))),
                );
                if (normalized.kind !== "fullText") throw new Error("Expected the admitted message text");
                return normalized.observation;
            }
            const observation = readObservation(claim.envelope);
            expect(observation.endpoint).toMatchObject({
                kind: "thread", id: `discord:channel:${threadId}`, parentId: `discord:channel:${channelId}`,
            });
            const destination = readDiscordChannelEndpointId(observation.endpoint.id);
            if (destination === null) throw new Error("Expected a Discord reply destination");
            const reply: Extract<PluginWebhookDiscordRequestV1, { name: "sendMessage" }>["message"] = {
                content: "Thread reply", allowed_mentions: { parse: [] },
                message_reference: { message_id: observation.message.id, fail_if_not_exists: false },
            };
            const posts: { path: string; body: unknown }[] = [];
            const discordFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
                const url = new URL(input instanceof Request ? input.url : input);
                expect(url.host).toBe("discord.com");
                expect(new Headers(init?.headers).get("authorization")).toBe("Bot fixture-token");
                if (init?.method === "POST") {
                    posts.push({ path: url.pathname, body: await new Response(init.body).json() });
                    return Response.json({ id: "144000000000000019", channel_id: url.pathname.split("/").at(-2) });
                }
                const result = await request({ url: url.href, method: "GET", redirect: "error" });
                return new Response(Uint8Array.from(result.body), { status: result.status, headers: result.headers });
            });
            try {
                await expect(answerHomeDiscordRequestV1({ accountId: account.id, callerPluginId: claim.endpoint.webhookContribution.pluginId,
                    input: { applicationId, scope: authorizedScope, sourceInstanceId: claim.endpoint.sourceInstanceId,
                        request: { name: "sendMessage", channelId: destination, message: reply } },
                })).resolves.toMatchObject({ kind: "answered", status: 200 });
                const directClaim = await claimPluginWebhookDeliveryV1({ accountId: directAccount.id, machine: {
                    machineId: "machine-direct", machineInstallationId: "installation-direct",
                } });
                if (directClaim.kind !== "delivery") throw new Error("Expected a direct-message delivery");
                const direct = readObservation(directClaim.envelope);
                const directDestination = readDiscordChannelEndpointId(direct.endpoint.id);
                if (directDestination === null) throw new Error("Expected a Discord direct-message destination");
                const directReply = { ...reply, content: "Direct reply",
                    message_reference: { ...reply.message_reference, message_id: direct.message.id, fail_if_not_exists: false as const } };
                await expect(answerHomeDiscordRequestV1({ accountId: directAccount.id,
                    callerPluginId: directClaim.endpoint.webhookContribution.pluginId,
                    input: { applicationId, scope: { kind: "directMessage", userId: authorId },
                        sourceInstanceId: directClaim.endpoint.sourceInstanceId,
                        request: { name: "sendMessage", channelId: directDestination, message: directReply } },
                })).resolves.toMatchObject({ kind: "answered", status: 200 });
                expect(posts).toEqual([
                    { path: `/api/v10/channels/${threadId}/messages`, body: reply },
                    { path: `/api/v10/channels/${directChannelId}/messages`, body: directReply },
                ]);
            } finally { discordFetch.mockRestore(); }
        } finally {
            configured.resolve();
            allowDelivery.resolve();
            await worker.stop();
        }
        expect(socket.close).toHaveBeenCalledOnce();
    });

    it.each([
        { mode: "plain", notice: null, wakeEnabled: true, power: "stopped" },
        { mode: "e2ee", notice: "delivered", wakeEnabled: true, power: "stopped" },
        { mode: "plain", notice: "delivered", wakeEnabled: true, power: "suspended" },
        { mode: "e2ee", notice: "outcomeUnknown", wakeEnabled: true, power: "stopped" },
        { mode: "plain", notice: "delivered", wakeEnabled: false, power: "stopped" },
    ] as const)("keeps verified Telegram custody and only announces a wake that was armed ($mode, $notice, $power, wake=$wakeEnabled)", async ({ mode, notice, wakeEnabled, power }) => {
        const { account, route, endpoint } = await seedCurrentTarget("telegram_secret_token_v1");
        const contentKey = mode === "e2ee" ? tweetnacl.box.keyPair() : null;
        if (contentKey) {
            const signing = tweetnacl.sign.keyPair();
            await db.account.update({ where: { id: account.id }, data: {
                encryptionMode: "e2ee",
                publicKey: Buffer.from(signing.publicKey).toString("hex"),
                contentPublicKey: Buffer.from(contentKey.publicKey),
                contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({
                    accountSigningSecretKey: signing.secretKey,
                    contentPublicKey: contentKey.publicKey,
                })),
            } });
        }
        const { controller, managed } = await seedStoppedWakeTarget(account.id, wakeEnabled, power);
        if (notice) {
            const resourceId = randomUUID();
            await db.savedSecretResource.create({ data: {
                id: resourceId, ownerAccountId: account.id, displayName: "Wake Telegram", kind: "token", revision: 1,
                encryptionMode: "plain", storedContent: encodeSensitiveContentForAtRestStorage({
                    keyPath: ["storage", "saved_secret_resource", resourceId, "v1"], contentMode: "plain",
                    contentSchema: SavedSecretResourceStoredContentV1Schema,
                    content: { t: "plain", v: { v: 1, name: "Wake Telegram", kind: "token", value: "123456:hosted-test",
                        hostedWorkerConsents: [{ service: "always_on", purpose: "channel_status_notice" }],
                    } },
                }),
            } });
            await db.pluginWebhookEndpoint.update({ where: { id: endpoint.id }, data: {
                telegramStatusNoticeBinding: { resourceId, resourceRevision: 1, botId: "123456" },
            } });
        }
        await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { currentCredentialId: null } });
        const secret = "telegram-test-token";
        await createInitialPluginWebhookCredentialV1({ routeId: route.id, credentialVersionId: "telegram-credential", secret });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerPluginWebhookIngressRoute(app, {
            env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" },
            distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
        });
        const nativeFetch = globalThis.fetch;
        const requestTelegram = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
            expect(String(url)).toBe("https://api.telegram.org/bot123456:hosted-test/sendMessage");
            expect(JSON.parse(new TextDecoder().decode(init?.body as Uint8Array))).toMatchObject({
                chat_id: "77", text: "Waking your machine…",
            });
            if (notice === "outcomeUnknown") throw new Error("connection lost after dispatch");
            return Response.json({ ok: true, result: { message_id: 23 } });
        });
        try {
            const address = await app.listen({ host: "127.0.0.1", port: 0 });
            const message = (text: string, senderId = 77, chatId = 77) => ({
                message_id: 9, date: 1796320000, text, from: { id: senderId, is_bot: false, first_name: "Sender" },
                chat: { id: chatId, type: "private" },
            });
            const post = async (token: string, text: string, senderId = 77, chatId = 77) => {
                const response = await nativeFetch(`${address}/v1/plugins/webhooks/${route.opaqueRouteId}`, {
                    method: "POST",
                    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": token },
                    body: JSON.stringify({ update_id: 1001, message: message(text, senderId, chatId) }),
                });
                return { status: response.status, body: await response.text() };
            };
            const wakeChange = () => db.accountChange.findUnique({ where: { accountId_kind_entityId: {
                accountId: account.id, kind: "account", entityId: managed.id,
            } }, select: { cursor: true, hint: true } });
            const expectNoEffects = async () => {
                expect(await db.pluginWebhookDelivery.count({ where: { endpointId: endpoint.id } })).toBe(0);
                expect(await wakeChange()).toBeNull();
                expect(requestTelegram).not.toHaveBeenCalled();
            };
            if (notice === "delivered") {
                expect(await post(secret, "unconfigured")).toEqual({ status: 404, body: "" });
                await expectNoEffects();
            }
            await db.pluginWebhookEndpoint.update({ where: { id: endpoint.id }, data: {
                routingPolicy: { kind: "telegramSenderAllowListV1", chatId: "77", messageThreadId: null, allowedSenderIds: ["77"] },
            } });
            expect(await post("unauthenticated", "ignored")).toEqual({ status: 401, body: "" });
            if (notice === "delivered") {
                expect(await post(secret, "wrong-chat", 88, 88)).toEqual({ status: 202, body: "" });
                expect(await post(secret, "wrong-sender", 88)).toEqual({ status: 202, body: "" });
                await expectNoEffects();
            }
            expect(await post(secret, "original")).toEqual({ status: 202, body: "" });
            if (notice && wakeEnabled) {
                await vi.waitFor(async () => expect(await db.pluginWebhookDelivery.findFirstOrThrow({ where: { endpointId: endpoint.id } }))
                    .toMatchObject({ statusNoticeOutcome: notice, statusNoticeSentAt: notice === "delivered" ? expect.any(Date) : null }));
            }
            const delivery = await db.pluginWebhookDelivery.findFirstOrThrow({ where: { endpointId: endpoint.id } });
            expect(delivery.payload).toMatchObject({ t: mode === "e2ee" ? "encrypted" : "plain" });
            const custodyApp = createAuthenticatedTestApp();
            registerPluginWebhookEndpointRoutes(custodyApp, undefined, {
                HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            });
            try {
                const readCustody = (accountId: string) => custodyApp.inject({
                    method: "POST", url: "/v1/plugins/webhooks/delivery/wake/read",
                    headers: { "x-test-user-id": accountId }, payload: { deliveryId: delivery.id },
                });
                const custody = await readCustody(account.id);
                expect(custody.statusCode).toBe(200);
                expect(custody.json()).toMatchObject({
                    deliveryId: delivery.id, stages: !wakeEnabled ? ["received"]
                        : notice === "delivered" ? ["received", "statusNoteSent", "wakingMachine"] : ["received", "wakingMachine"],
                    machine: { machineId: "machine-1", managedId: managed.id, power },
                    incoming: delivery.payload, incomingConversation: null, statusNotice: notice === null || !wakeEnabled ? null : {
                        outcome: notice, sentAt: notice === "delivered" ? expect.any(Number) : null,
                    }, reply: null,
                });
                expect((await readCustody("another-account")).statusCode).toBe(404);
                if (mode === "e2ee") expect(custody.body).not.toContain("original");
            } finally {
                await custodyApp.close();
            }
            const firstWake = await wakeChange();
            if (wakeEnabled) expect(firstWake?.hint).toMatchObject({ managedMachinePolicy: true, machineId: controller.machineId });
            else expect(firstWake).toBeNull();
            expect(await post(secret, "duplicate")).toEqual({ status: 202, body: "" });
            expect(await db.pluginWebhookDelivery.count({ where: { endpointId: endpoint.id } })).toBe(1);
            expect(requestTelegram).toHaveBeenCalledTimes(notice && wakeEnabled ? 1 : 0);
            await expect(wakeChange()).resolves.toEqual(firstWake);
            await expect(readManagedWakeTargets({ actorAccountId: account.id, request: {
                homeId: SERVER_IDENTITY_ID, controller,
            } })).resolves.toMatchObject({ targets: wakeEnabled ? [{
                managedId: managed.id, origin: { kind: "webhook-delivery", deliveryId: delivery.id, endpointId: endpoint.id },
            }] : [] });
            const claim = await claimPluginWebhookDeliveryV1({ accountId: account.id, machine: {
                machineId: "machine-1", machineInstallationId: "installation-1",
            } });
            expect(claim).toMatchObject({ kind: "delivery", deliveryId: delivery.id, envelope: delivery.payload });
            if (claim.kind !== "delivery") throw new Error("Expected the enrolled installation to claim the delivery");
            const envelope = StoredPluginWebhookDeliveryContentV1Schema.parse(claim.envelope);
            let content: PluginWebhookDeliveryContentV1;
            if (envelope.t === "encrypted" && contentKey) {
                const plaintext = openBoxBundle({
                    bundle: decodeBase64(envelope.c, "base64"), recipientSecretKeyOrSeed: contentKey.secretKey,
                });
                if (!plaintext) throw new Error("Expected the claimed envelope to open with the Account key");
                content = PluginWebhookDeliveryContentV1Schema.parse(JSON.parse(new TextDecoder().decode(plaintext)));
            } else if (envelope.t === "plain" && !contentKey) {
                content = envelope.v;
            } else {
                throw new Error("Expected the claim envelope to match the Account encryption mode");
            }
            expect(content).toMatchObject({ headers: [], verified: {
                verifier: "telegram_secret_token_v1", providerDeliveryId: "1001",
            } });
            expect(JSON.parse(Buffer.from(content.rawBodyBase64, "base64").toString())).toEqual({
                update_id: 1001, message: message("original"),
            });
        } finally {
            await app.close();
            requestTelegram.mockRestore();
        }
    });

    it.each([
        { chatId: -101, chatType: "group", topic: null, ordinaryReply: false },
        { chatId: -100200, chatType: "supergroup", topic: null, ordinaryReply: true },
        { chatId: -100200, chatType: "supergroup", topic: 31, ordinaryReply: false },
    ] as const)("admits one Telegram wake for the approved $chatType place and sender (topic $topic)", async ({ chatId, chatType, topic, ordinaryReply }) => {
        const { account, route, endpoint } = await seedCurrentTarget("telegram_secret_token_v1");
        const { controller, managed } = await seedStoppedWakeTarget(account.id);
        await db.pluginWebhookEndpoint.update({ where: { id: endpoint.id }, data: {
            routingPolicy: {
                kind: "telegramSenderAllowListV1", chatId: String(chatId),
                messageThreadId: topic === null ? null : String(topic), allowedSenderIds: ["77"],
            },
        } });
        await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { currentCredentialId: null } });
        const secret = "telegram-group-test";
        process.env.HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX = "20";
        await createInitialPluginWebhookCredentialV1({ routeId: route.id, credentialVersionId: "telegram-credential", secret });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerPluginWebhookIngressRoute(app, {
            env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" },
            distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
        });
        const message = {
            message_id: 9, date: 1796320000, text: "hello", from: { id: 77, is_bot: false, first_name: "Sender" },
            chat: { id: chatId, type: chatType },
            ...(topic === null ? {} : { message_thread_id: topic, is_topic_message: true }),
            ...(ordinaryReply ? { message_thread_id: 11, reply_to_message: { message_id: 11 } } : {}),
        };
        const post = (updateId: number, overrides: Record<string, unknown> = {}) => app.inject({
            method: "POST", url: `/v1/plugins/webhooks/${route.opaqueRouteId}`,
            headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
            payload: { update_id: updateId, message: { ...message, ...overrides } },
        });
        try {
            expect((await post(1000, { from: { id: 88, is_bot: false, first_name: "Other" } })).statusCode).toBe(202);
            expect((await post(1001, { chat: { id: -100999, type: "supergroup" } })).statusCode).toBe(202);
            if (topic === null) {
                expect((await post(1002, { text: undefined, migrate_to_chat_id: -100999 })).statusCode).toBe(202);
            } else {
                expect((await post(1002, { message_thread_id: topic + 1 })).statusCode).toBe(202);
            }
            await expectHostedDeliveryEffects(account.id, managed.id, 0);
            expect((await post(1003)).statusCode).toBe(202);
            await expectHostedDeliveryEffects(account.id, managed.id, 1);
            const firstWake = await db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
                accountId: account.id, kind: "account", entityId: managed.id,
            } }, select: { cursor: true } });
            expect((await post(1003)).statusCode).toBe(202);
            await expectHostedDeliveryEffects(account.id, managed.id, 1);
            const delivery = await db.pluginWebhookDelivery.findFirstOrThrow({ where: { endpointId: endpoint.id } });
            await expect(readManagedWakeTargets({ actorAccountId: account.id, request: {
                homeId: SERVER_IDENTITY_ID, controller,
            } })).resolves.toMatchObject({ targets: [{
                managedId: managed.id, origin: { kind: "webhook-delivery", deliveryId: delivery.id, endpointId: endpoint.id },
            }] });
            await expect(db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
                accountId: account.id, kind: "account", entityId: managed.id,
            } }, select: { cursor: true } })).resolves.toEqual(firstWake);
        } finally {
            await app.close();
        }
    });

    it.each([null, 31] as const)("lets an addressed pairing command choose its Telegram group place (topic %s)", async (topic) => {
        const { account, route, endpoint } = await seedCurrentTarget("telegram_secret_token_v1");
        const { managed } = await seedStoppedWakeTarget(account.id);
        await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { currentCredentialId: null } });
        const secret = "telegram-shared-pairing-token";
        await createInitialPluginWebhookCredentialV1({ routeId: route.id, credentialVersionId: "telegram-credential", secret });
        await db.pluginWebhookEndpoint.update({ where: { id: endpoint.id }, data: { routingPolicy: { kind: "telegramSenderPairingV1" } } });
        const app = createAuthenticatedTestApp();
        Object.assign(process.env, { HAPPIER_PUBLIC_SERVER_URL: "https://happier.example", HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: "20" });
        registerPluginWebhookEndpointRoutes(app, undefined, { HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" });
        registerPluginWebhookIngressRoute(app, {
            env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" },
            distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
        });
        const update = (payload: object) => app.inject({
            method: "POST", url: PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.routingPolicy.update"],
            headers: { "x-test-user-id": account.id }, payload: { webhookEndpointId: endpoint.id, ...payload },
        });
        const state = () => db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.id } });
        const post = (id: number, extra: object = {}, text = "/start@HappierBot ABCD1234") => app.inject({
            method: "POST", url: `/v1/plugins/webhooks/${route.opaqueRouteId}`,
            headers: { "x-telegram-bot-api-secret-token": secret }, payload: {
                update_id: id, message: {
                    message_id: id, date: 1796320000, text,
                    ...(text.startsWith('/start@') ? { entities: [{ type: 'bot_command', offset: 0, length: text.indexOf(' ') }] } : {}),
                    from: { id: 77, is_bot: false, first_name: "Sender" },
                    chat: { id: -100200, type: "supergroup", title: "Group" },
                    ...(topic === null ? {} : { message_thread_id: topic, is_topic_message: true }), ...extra,
                },
            },
        });
        const sender = (id: number) => ({ from: { id, is_bot: false, first_name: "Sender" } });
        try {
            expect((await update({ pairing: {
                kind: "offerCode", codeDigest: computeCanonicalDomainSeparatedDigest("happier.webhook.pairingCode.v1", ["ABCD1234"]),
                expiresAtMs: Date.now() + 600_000, botUsername: "HappierBot",
            } })).statusCode).toBe(200);
            expect((await post(6100, { forward_date: 1796319999 })).statusCode).toBe(202);
            expect((await post(6101, { sender_chat: { id: -100300, type: "supergroup" } })).statusCode).toBe(202);
            expect((await post(6107, {}, "/start@SomeOtherBot ABCD1234")).statusCode).toBe(202);
            await expectHostedDeliveryEffects(account.id, managed.id, 0);
            expect((await post(6102)).statusCode).toBe(202);
            const endpointId = topic === null ? "-100200" : `-100200:${topic}`;
            expect((await state()).routingPolicy).toEqual({ kind: "telegramSenderPairingV1", pairedChatId: "-100200",
                pairedMessageThreadId: topic === null ? null : String(topic), pairedSenderId: "77" });
            expect((await post(6102)).statusCode).toBe(202);
            expect((await post(6103, sender(88))).statusCode).toBe(202);
            expect((await post(6104, {}, "before approval")).statusCode).toBe(202);
            await expectHostedDeliveryEffects(account.id, managed.id, 1);
            const confirm = (place: string, senderId: string) => update({ pairing: { kind: "confirm", endpointId: place, senderId } });
            expect((await confirm("-100200:99", "77")).statusCode).toBe(409);
            expect((await confirm(endpointId, "88")).statusCode).toBe(409);
            expect((await confirm(endpointId, "77")).statusCode).toBe(200);
            const confirmed = await state();
            const policy = { kind: "telegramSenderAllowListV1", allowedSenderIds: ["88"] };
            expect((await update({ expectedRevision: confirmed.revision, routingPolicy: policy })).statusCode).toBe(200);
            expect((await state()).routingPolicy).toEqual({ ...policy, chatId: "-100200",
                messageThreadId: topic === null ? null : String(topic) });
            expect((await post(6108, { ...sender(88), is_topic_message: true, message_thread_id: 99 }, "wrong topic")).statusCode).toBe(202);
            expect((await post(6105, sender(77), "removed")).statusCode).toBe(202);
            await expectHostedDeliveryEffects(account.id, managed.id, 1);
            expect((await post(6106, sender(88), "added")).statusCode).toBe(202);
            await expectHostedDeliveryEffects(account.id, managed.id, 2);
        } finally { await app.close(); }
    });

    it("lets only the private message with the offered code choose a waiting Telegram endpoint's chat", async () => {
        const { account, route, endpoint } = await seedCurrentTarget("telegram_secret_token_v1");
        const { managed } = await seedStoppedWakeTarget(account.id);
        await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { currentCredentialId: null } });
        const secret = "telegram-pairing-token";
        await createInitialPluginWebhookCredentialV1({ routeId: route.id, credentialVersionId: "telegram-credential", secret });
        await db.pluginWebhookEndpoint.update({ where: { id: endpoint.id }, data: {
            routingPolicy: { kind: "telegramSenderPairingV1" },
        } });
        Object.assign(process.env, { HAPPIER_PUBLIC_SERVER_URL: "https://happier.example",
            HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: "20" });
        const start = async () => {
            const app = createAuthenticatedTestApp();
            registerPluginWebhookEndpointRoutes(app, undefined, { HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" });
            registerPluginWebhookIngressRoute(app, {
                env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" },
                distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
            });
            return { app, baseUrl: await app.listen({ host: "127.0.0.1", port: 0 }) };
        };
        let home = await start();
        const digest = (code: string) => computeCanonicalDomainSeparatedDigest("happier.webhook.pairingCode.v1", [code]);
        const read = async () => {
            const response = await fetch(`${home.baseUrl}${PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.read"]}`, {
                method: "POST", headers: { "x-test-user-id": account.id, "content-type": "application/json" },
                body: JSON.stringify({ webhookEndpointId: endpoint.id }),
            });
            return await response.json() as { revision: number; routingPolicy: unknown };
        };
        const update = async (pairing: object, options: { headers?: Record<string, string> } = {}) => {
            const response = await fetch(`${home.baseUrl}${PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.routingPolicy.update"]}`, {
                method: "POST",
                headers: { "x-test-user-id": account.id, "content-type": "application/json", ...options.headers },
                body: JSON.stringify({ webhookEndpointId: endpoint.id, pairing }),
            });
            return response.status;
        };
        const offer = (code: string, extra: object = {}) => ({
            kind: "offerCode", codeDigest: digest(code), expiresAtMs: Date.now() + 600_000, ...extra,
        });
        let updateId = 5000;
        const message = (text: string, sender = 77, extra: object = {}) => ({
            message_id: 9, date: 1796320000, text, from: { id: sender, is_bot: false, first_name: "Sender" },
            chat: { id: sender, type: "private" }, ...extra,
        });
        const post = async (update: object, token = secret) => (await fetch(`${home.baseUrl}/v1/plugins/webhooks/${route.opaqueRouteId}`, {
            method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": token },
            body: JSON.stringify({ update_id: updateId++, ...update }),
        })).status;
        const deliveries = () => db.pluginWebhookDelivery.count({ where: { endpointId: endpoint.id } });
        const dropped = async (update: object) => {
            const before = await deliveries();
            expect(await post(update)).toBe(202);
            expect(await deliveries()).toBe(before);
        };
        try {
            // Waiting: nothing is stored, charged or woken, and only the bot's own secret is answered with success.
            await dropped({ message: message("hello") });
            await dropped({ message: message("/start ABCD1234") });
            expect(await post({ message: message("/start ABCD1234") }, "wrong-secret")).toBe(401);
            await expectHostedDeliveryEffects(account.id, managed.id, 0);

            // Only the person offers a code; an agent's token cannot.
            expect(await update(offer("ABCD1234"), { headers: { "x-test-auth-token-kind": "terminal" } })).toBe(403);
            expect(await update(offer("ABCD1234", { expiresAtMs: Date.now() - 1 }))).toBe(200);
            await dropped({ message: message("/start ABCD1234") });
            expect(await update(offer("ABCD1234"))).toBe(200);
            expect(await update(offer("WXYZ5678"))).toBe(200);
            expect((await read()).routingPolicy).toEqual({ kind: "telegramSenderPairingV1" });
            await dropped({ message: message("/start ABCD1234") });
            for (const refused of [
                { message: message("WXYZ5678") },
                { message: message("/start WXYZ5678 now") },
                { edited_message: message("/start WXYZ5678") },
                { message: message("/start WXYZ5678", 77, { forward_origin: { type: "user" } }) },
                { message: message("/start WXYZ5678", 77, { via_bot: { id: 5, is_bot: true, first_name: "Bot" } }) },
                { message: message("/start WXYZ5678", 77, { from: { id: 77, is_bot: true, first_name: "Bot" } }) },
                { message: message("/start WXYZ5678", 77, { chat: { id: 88, type: "private" } }) },
                { message: message("/start WXYZ5678", 77, { chat: { id: -100123, type: "supergroup", title: "Group" } }) },
                { message: message("/start WXYZ5678", 77, { message_thread_id: 3 }) },
                { message: { ...message("x"), text: undefined, caption: "/start WXYZ5678" } },
            ]) await dropped(refused);
            await expectHostedDeliveryEffects(account.id, managed.id, 0);

            // The offered code survives a Home restart, and of two calls with it exactly one chooses the chat.
            await home.app.close();
            home = await start();
            const raced = await Promise.all([77, 88].map(async (sender) => ({
                sender, status: await post({ message: message("/start WXYZ5678", sender) }),
            })));
            expect(await deliveries()).toBe(1);
            const paired = await read();
            const pairedChatId = (paired.routingPolicy as { pairedChatId: string }).pairedChatId;
            expect(paired.routingPolicy).toEqual({ kind: "telegramSenderPairingV1", pairedChatId });
            const winner = Number(pairedChatId);
            const loser = winner === 77 ? 88 : 77;
            expect(raced.find(({ sender }) => sender === winner)?.status).toBe(202);
            const first = await db.pluginWebhookDelivery.findFirstOrThrow({ where: { endpointId: endpoint.id } });
            expect(first.endpointRevision).toBe(paired.revision);
            await expectHostedDeliveryEffects(account.id, managed.id, 1);

            // Another chat stays refused with a success answer, so the paired chat's next message is not held back.
            await dropped({ message: message("/start WXYZ5678", loser) });
            expect(await post({ message: message("next", winner) })).toBe(202);
            expect(await deliveries()).toBe(2);

            // A wrong first person is dropped only by the person's explicit press.
            expect(await update(offer("NEWC0DE1"))).toBe(200);
            expect((await read()).routingPolicy).toEqual({ kind: "telegramSenderPairingV1", pairedChatId });
            expect(await update(offer("NEWC0DE1", { replacePairedSender: true }), { headers: { "x-test-auth-token-kind": "terminal" } })).toBe(403);
            expect(await update({ kind: "confirm", chatId: String(loser) })).toBe(409);
            expect((await read()).routingPolicy).toEqual({ kind: "telegramSenderPairingV1", pairedChatId });
            expect(await update(offer("NEWC0DE1", { replacePairedSender: true }))).toBe(200);
            await dropped({ message: message("still me", winner) });
            // Codes are read the way people type them.
            expect(await post({ message: message("/pair newcodel", loser) })).toBe(202);
            expect((await read()).routingPolicy).toEqual({ kind: "telegramSenderPairingV1", pairedChatId: String(loser) });

            // Once confirmed, the chat can no longer be replaced this way.
            expect(await update({ kind: "confirm", chatId: String(loser) })).toBe(200);
            const confirmed = { kind: "telegramSenderAllowListV1", chatId: String(loser), messageThreadId: null, allowedSenderIds: [String(loser)] };
            expect((await read()).routingPolicy).toEqual(confirmed);
            expect(await update({ kind: "confirm", chatId: String(loser) })).toBe(200);
            expect(await update({ kind: "confirm", chatId: String(winner) })).toBe(409);
            expect(await update(offer("NEWC0DE2"))).toBe(200);
            expect(await update(offer("NEWC0DE2", { replacePairedSender: true }))).toBe(409);
            expect((await read()).routingPolicy).toEqual(confirmed);
            await dropped({ message: message("/start NEWC0DE2", winner) });
            expect(await post({ message: message("linked", loser) })).toBe(202);
        } finally { await home.app.close(); }
    });

    it("reads, updates, and enforces a Linear sender policy over HTTP on fresh SQLite", async () => {
        const { account, route, endpoint } = await seedCurrentTarget("linear_hmac_sha256_v1");
        await seedStoppedWakeTarget(account.id);
        await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { currentCredentialId: null } });
        const signingSecret = "linear-qa-secret";
        await createInitialPluginWebhookCredentialV1({ routeId: route.id,
            credentialVersionId: "linear-credential", secret: signingSecret });
        Object.assign(process.env, { HAPPIER_PUBLIC_SERVER_URL: "https://happier.example",
            HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: "10" });
        const app = createAuthenticatedTestApp();
        registerPluginWebhookEndpointRoutes(app, undefined, { HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" });
        registerPluginWebhookIngressRoute(app, {
            env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" },
            distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
        });
        const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
        const call = async (actionId: "plugin.webhook.endpoint.read" | "plugin.webhook.endpoint.routingPolicy.update", payload: object) => {
            const response = await fetch(`${baseUrl}${PluginWebhookActionHttpPathsV1[actionId]}`, {
                method: "POST", headers: { "x-test-user-id": account.id, "content-type": "application/json" },
                body: JSON.stringify(payload),
            });
            return { status: response.status, body: await response.json() };
        };
        const deliver = async (actorId: string) => {
            const payload = JSON.stringify({ type: "Issue", actor: { type: "user", id: actorId },
                webhookTimestamp: Date.now() });
            const signature = createHmac("sha256", signingSecret).update(payload).digest("hex");
            return await fetch(`${baseUrl}/v1/plugins/webhooks/${route.opaqueRouteId}`, {
                method: "POST", headers: { "content-type": "application/json", "linear-signature": signature,
                    "linear-delivery": randomUUID(), "linear-event": "Issue" }, body: payload,
            });
        };
        try {
            const allowedActor = "11111111-1111-4111-8111-111111111111";
            expect((await deliver(allowedActor)).status).toBe(404);
            const unset = await call("plugin.webhook.endpoint.read", { webhookEndpointId: endpoint.id });
            expect(unset.status).toBe(200);
            expect(unset.body).toMatchObject({ senderPolicyKind: "linearActorAllowListV1" });
            const policy = { kind: "linearActorAllowListV1", allowedSenderIds: [allowedActor] };
            const added = await call("plugin.webhook.endpoint.routingPolicy.update", {
                webhookEndpointId: endpoint.id, expectedRevision: endpoint.revision, routingPolicy: policy,
            });
            expect(added.status).toBe(200);
            const inspected = await call("plugin.webhook.endpoint.read", { webhookEndpointId: endpoint.id });
            expect(inspected.body).toMatchObject({ senderPolicyKind: policy.kind, routingPolicy: policy });
            expect((await deliver(allowedActor)).status).toBe(202);
            expect((await deliver("22222222-2222-4222-8222-222222222222")).status).toBe(401);
            const removed = await call("plugin.webhook.endpoint.routingPolicy.update", {
                webhookEndpointId: endpoint.id,
                expectedRevision: PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema.parse(added.body).revision,
                routingPolicy: { kind: policy.kind, allowedSenderIds: [] },
            });
            expect(removed.status).toBe(200);
            expect((await deliver(allowedActor)).status).toBe(401);
        } finally { await app.close(); }
    });

    it.each(["slack_events_hmac_v1", "inbound_email_webhook_v1"] as const)("requires a sender allow-list for %s before waking compute or debiting quota", async (verifierKind) => {
        const { account, route, endpoint } = await seedCurrentTarget(verifierKind);
        await db.account.create({ data: { id: "another-account", publicKey: null, encryptionMode: "plain" } });
        const { managed } = await seedStoppedWakeTarget(account.id);
        Object.assign(process.env, {
            HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: "10",
            HAPPIER_PUBLIC_SERVER_URL: "https://happier.example",
        });
        await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { currentCredentialId: null } });
        const secret = Buffer.from("provider-signing-secret");
        const isSlack = verifierKind === "slack_events_hmac_v1";
        await createInitialPluginWebhookCredentialV1({ routeId: route.id, credentialVersionId: "signed-credential",
            secret: isSlack ? secret.toString() : `whsec_${secret.toString("base64")}` });
        const app = createAuthenticatedTestApp();
        registerPluginWebhookEndpointRoutes(app, undefined, { HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" });
        registerPluginWebhookIngressRoute(app, {
            env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" },
            distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
        });
        const post = (body: object, options: { offset?: number; id?: string; tampered?: boolean } = {}) => {
            const payload = JSON.stringify(body);
            const timestamp = Math.floor(Date.now() / 1_000) + (options.offset ?? 0);
            const id = options.id ?? "msg_first";
            const signedPayload = options.tampered ? "{}" : payload;
            const headers = isSlack
                ? { "x-slack-request-timestamp": String(timestamp), "x-slack-signature": `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${signedPayload}`).digest("hex")}` }
                : { "svix-id": id, "svix-timestamp": String(timestamp), "svix-signature": `v1,${createHmac("sha256", secret).update(`${id}.${timestamp}.${signedPayload}`).digest("base64")}` };
            return app.inject({ method: "POST", url: `/v1/plugins/webhooks/${route.opaqueRouteId}`,
                headers: { ...headers, "content-type": "application/json" }, payload });
        };
        const updatePolicy = (accountId: string, expectedRevision: number, routingPolicy: object) => app.inject({
            method: "POST",
            url: PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.routingPolicy.update"],
            headers: { "x-test-user-id": accountId },
            payload: { webhookEndpointId: endpoint.id, expectedRevision, routingPolicy },
        });
        try {
            if (isSlack) {
                const request = { type: "url_verification", challenge: "provider-challenge" };
                const operations: string[] = [];
                const stopObserving = observeSqliteRequests({ before: ({ action, model }) => { if (model) operations.push(action); } });
                const challenge = await post(request).finally(stopObserving);
                expect(challenge.statusCode).toBe(200);
                expect(challenge.json()).toEqual({ challenge: "provider-challenge" });
                expect(operations.length).toBeGreaterThan(0);
                expect(operations.filter((action) => !action.startsWith("find"))).toEqual([]);
                expect((await post(request, { tampered: true })).statusCode).toBe(401);
                expect((await post({ type: "unknown_event" })).statusCode).toBe(401);
                expect((await post({ type: "event_callback", event_id: "Ev0123", team_id: "T123", api_app_id: "A123" })).statusCode).toBe(401);
                expect((await post({ type: "event_callback", event_id: "Ev0123", team_id: "T123", api_app_id: "A123", event: { type: "unknown_event" } })).statusCode).toBe(401);
                expect(await db.pluginWebhookDelivery.count()).toBe(0);
            }
            const allowed = isSlack
                ? { type: "event_callback", event_id: "Ev0123", team_id: "T123", api_app_id: "A123", event: { type: "message", user: "U123" } }
                : { type: "email.received", data: { message_id: "<same@example.test>", email_id: "0123", from: " ALLOWED@Example.Test " } };
            const refused = isSlack
                ? { ...allowed, event_id: "Ev456", event: { type: "message", user: "U456" } }
                : { type: "email.received", data: { message_id: "<different@example.test>", email_id: "0456", from: "other@example.test" } };
            expect((await post(allowed, { tampered: true })).statusCode).toBe(401);
            expect((await post(allowed, { offset: -301 })).statusCode).toBe(401);
            const noPolicy = await post(refused);
            await expectHostedDeliveryEffects(account.id, managed.id, 0);
            expect(noPolicy.statusCode).toBe(401);

            const policy = isSlack
                ? { kind: "slackSenderAllowListV1", allowedSenderIds: ["U123"] }
                : { kind: "emailSenderAllowListV1", allowedSenderIds: ["Allowed@example.TEST"] };
            const readEndpoint = () => app.inject({
                method: "POST",
                url: PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.read"],
                headers: { "x-test-user-id": account.id },
                payload: { webhookEndpointId: endpoint.id },
            });
            // With nothing stored yet, the read still names the sender list this endpoint accepts.
            const unset = await readEndpoint();
            expect(unset.statusCode, unset.body).toBe(200);
            expect(unset.json().routingPolicy).toBeUndefined();
            expect(unset.json().senderPolicyKind).toBe(policy.kind);
            expect((await updatePolicy("another-account", endpoint.revision, policy)).statusCode).toBe(404);
            const duplicate = await updatePolicy(account.id, endpoint.revision, isSlack
                ? { kind: "slackSenderAllowListV1", allowedSenderIds: ["U123", "U123"] }
                : { kind: "emailSenderAllowListV1", allowedSenderIds: ["Allowed@example.TEST", "allowed@example.test"] });
            expect(duplicate.statusCode).toBe(400);
            expect(duplicate.json()).toMatchObject({ error: "invalid_routing_policy" });
            expect((await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.id } })).revision).toBe(endpoint.revision);
            const added = await updatePolicy(account.id, endpoint.revision, policy);
            expect(added.statusCode, added.body).toBe(200);
            expect(added.json()).toMatchObject({ webhookEndpointId: endpoint.id, revision: endpoint.revision + 1 });
            expect((await updatePolicy(account.id, added.json().revision, { kind: policy.kind, allowedSenderIds: ["*"] })).statusCode).toBe(400);
            expect((await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.id } })).routingPolicy).toEqual(isSlack
                ? policy
                : { kind: "emailSenderAllowListV1", allowedSenderIds: ["allowed@example.test"] });
            const inspected = await readEndpoint();
            expect(inspected.statusCode, inspected.body).toBe(200);
            expect(inspected.json().senderPolicyKind).toBe(policy.kind);
            expect(inspected.json().routingPolicy).toEqual(isSlack
                ? policy
                : { kind: "emailSenderAllowListV1", allowedSenderIds: ["allowed@example.test"] });
            expect((await post(refused)).statusCode).toBe(401);
            await expectHostedDeliveryEffects(account.id, managed.id, 0);

            expect((await post(allowed)).statusCode).toBe(202);
            expect((await post(allowed, { id: "msg_duplicate" })).statusCode).toBe(202);
            // Nobody vouched for an email's sender yet, so it waits for the computer instead of waking it.
            await expectHostedDeliveryEffects(account.id, managed.id, 1, isSlack);
            const removed = await updatePolicy(account.id, added.json().revision, { kind: policy.kind, allowedSenderIds: [] });
            expect(removed.statusCode).toBe(200);
            expect((await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.id } })).routingPolicy).toEqual({ kind: policy.kind, allowedSenderIds: [] });
            const afterRemoval = isSlack
                ? { ...allowed, event_id: "Ev789" }
                : { type: "email.received", data: { message_id: "<removed@example.test>", from: "ALLOWED@Example.Test" } };
            expect((await post(afterRemoval)).statusCode).toBe(401);
        } finally {
            await app.close();
        }
    });

    it.each(["plain", "e2ee"] as const)("checks signed Resend mail before waking the %s Account's computer", async (mode) => {
        const { account, route, endpoint } = await seedCurrentTarget("inbound_email_webhook_v1", true);
        const { managed, controller } = await seedStoppedWakeTarget(account.id);
        const contentKey = tweetnacl.box.keyPair();
        if (mode === "e2ee") {
            const signing = tweetnacl.sign.keyPair();
            await db.account.update({ where: { id: account.id }, data: {
                encryptionMode: mode,
                publicKey: Buffer.from(signing.publicKey).toString("hex"),
                contentPublicKey: Buffer.from(contentKey.publicKey),
                contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({
                    accountSigningSecretKey: signing.secretKey, contentPublicKey: contentKey.publicKey,
                })),
            } });
        }
        vi.stubEnv("HAPPIER_CANONICAL_SERVER_URL", "https://home.example.test");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        vi.stubEnv("HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX", "10");
        const mailbox = "inbox@example.test";
        const receivingAddress = "forward@receiving.example.test";
        const renewedAddress = "renewed@receiving.example.test";
        const sender = "allowed@example.test";
        const connectionId = "paired-mailbox";
        const sourceInstanceId = conversationConnectionWebhookSourceInstanceIdV1(connectionId);
        const apiKey = "re_fixture-receiving-key";
        const ref = { service: { pluginId: "happier.channel.email", localId: "email-imap-smtp" }, accountId: "paired-mailbox" };
        const written = await mutateQualifiedConnectedServiceCredential({
            accountId: account.id, ref, expectedCredentialRevision: null, authenticationModeId: "password-resend",
            metadata: { kind: "token", scopes: [] },
            content: mode === "plain" ? { t: "plain", v: { v: 1, values: { resendApiKey: apiKey, password: "fixture-password" } } }
                : { t: "encrypted", c: encodeBase64(new Uint8Array(64).fill(13), "base64") },
        });
        if (written.status !== "written") throw new Error(`Fixture could not write credential: ${written.status}`);
        await db.pluginWebhookEndpoint.update({ where: { id: endpoint.id }, data: {
            routingPolicy: { kind: "emailSenderAllowListV1", allowedSenderIds: [sender] },
            sourceInstanceId,
        } });
        await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { currentCredentialId: null } });
        const secret = Buffer.from("resend-signing-fixture");
        await createInitialPluginWebhookCredentialV1({
            routeId: route.id, credentialVersionId: "email-signing-key",
            secret: `whsec_${secret.toString("base64")}`,
        });
        const app = createAuthenticatedTestApp();
        registerSavedSecretResourceRoutes(app);
        registerPluginWebhookIngressRoute(app, {
            env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
                HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" },
            distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
        });
        const fetchResend = vi.fn(async (request: string | URL | Request, init?: RequestInit) => {
            const url = new URL(request instanceof Request ? request.url : request.toString());
            expect(url.origin).toBe("https://api.resend.com");
            expect(new Headers(request instanceof Request ? request.headers : init?.headers).get("authorization")).toBe(`Bearer ${apiKey}`);
            const id = url.pathname.split("/").at(-1);
            return Response.json({
                object: "email", id, from: id === "a1" ? "forged@example.test" : sender,
                to: [id === "a4" || id === "a5" ? renewedAddress : receivingAddress],
                message_id: `<${id}@example.test>`, authentication: { dmarc: "pass" },
                text: "private-fetched-body-fixture",
            });
        });
        vi.stubGlobal("fetch", fetchResend);
        const timestamp = Math.floor(Date.now() / 1_000);
        const post = (id: string, svixId = `evt-${id}`, tampered = false) => {
            const payload = JSON.stringify({ type: "email.received", data: {
                email_id: id, message_id: `<${id}@example.test>`, from: sender,
            } });
            const signature = createHmac("sha256", secret).update(`${svixId}.${timestamp}.${tampered ? "{}" : payload}`).digest("base64");
            return app.inject({ method: "POST", url: `/v1/plugins/webhooks/${route.opaqueRouteId}`,
                headers: { "svix-id": svixId, "svix-timestamp": String(timestamp), "svix-signature": `v1,${signature}`,
                    "content-type": "application/json" }, payload });
        };
        const savedSecretId = randomUUID();
        const base = { v: 3, name: "Email Allow", kind: "token", source: { kind: "qualified-connected-account", ref } };
        const grant = { ...base, hostedWorkerConsents: [{ service: "always_on", purpose: "cloud_session" }],
            ...(mode === "e2ee" ? { cloudSessionCredential: { credentialRevision: written.credentialRevision, values: { resendApiKey: apiKey } } } : {}) };
        const savedSecret = (action: "secrets.shared.create" | "secrets.shared.update", data: object) => app.inject({
            method: "POST", url: homeDomainActionPathForMethod(action, "POST"),
            headers: { "x-test-user-id": account.id }, payload: { resourceId: savedSecretId, displayName: base.name, kind: base.kind, ...data },
        });
        const update = (expectedRevision: number, stored: object) => savedSecret("secrets.shared.update", {
            expectedRevision, ...(mode === "e2ee" ? { toMode: "plain" } : {}), storedContent: { t: "plain", v: stored },
        });
        const pair = (receivingAddress: string) => ({ [endpoint.id]: { mailbox, receivingAddress } });
        const wakeChange = () => db.accountChange.findUnique({ where: { accountId_kind_entityId: {
            accountId: account.id, kind: "account", entityId: managed.id,
        } } });
        try {
            expect((await post("bad", "tampered", true)).statusCode).toBe(401);
            expect((await post("b0")).statusCode).toBe(202);
            await expectHostedDeliveryEffects(account.id, managed.id, 1, false);
            expect(fetchResend).not.toHaveBeenCalled();
            const allowed = await savedSecret("secrets.shared.create", {
                encryptionMode: "plain", termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                storedContent: { t: "plain", v: grant },
            });
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect((await post("b1")).statusCode).toBe(202);
            await expectHostedDeliveryEffects(account.id, managed.id, 2, false);
            expect(fetchResend).not.toHaveBeenCalled();
            const paired = await update(1, { ...grant, cloudSessionEmailEndpoints: pair(receivingAddress) });
            expect(paired.statusCode, paired.body).toBe(200);
            expect((await post("a1")).statusCode).toBe(202);
            await expectHostedDeliveryEffects(account.id, managed.id, 3, false);
            fetchResend.mockResolvedValueOnce(new Response(null, { status: 503 }));
            expect((await post("a2")).statusCode).toBe(503);
            await expectHostedDeliveryEffects(account.id, managed.id, 4, false);
            vi.stubEnv("HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN", "https://private-broker.example.test");
            expect((await post("b2")).statusCode).toBe(202);
            vi.stubEnv("HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN", undefined);
            await expectHostedDeliveryEffects(account.id, managed.id, 5, false);
            expect(fetchResend).toHaveBeenCalledTimes(2);
            fetchResend.mockResolvedValueOnce(new Response(null, { status: 429 }));
            expect((await post("a2")).statusCode).toBe(503);
            fetchResend.mockRejectedValueOnce(new TypeError("fetch failed"));
            expect((await post("a2")).statusCode).toBe(503);
            await expectHostedDeliveryEffects(account.id, managed.id, 5, false);
            expect((await post("a2")).statusCode).toBe(202);
            await expectHostedDeliveryEffects(account.id, managed.id, 5, true);
            expect(fetchResend).toHaveBeenCalledTimes(5);
            const firstWake = await wakeChange();
            expect((await post("a2", "evt-new-id")).statusCode).toBe(202);
            await expect(wakeChange()).resolves.toEqual(firstWake);
            const delivery = await db.pluginWebhookDelivery.findFirstOrThrow({ where: {
                endpointId: endpoint.id, emailSenderVerifiedForWake: true,
            } });
            const readWakeTargets = () => readManagedWakeTargets({ actorAccountId: account.id, request: {
                homeId: SERVER_IDENTITY_ID, controller,
            } });
            await expect(readWakeTargets()).resolves.toMatchObject({ targets: [{
                origin: { kind: "webhook-delivery", deliveryId: delivery.id, endpointId: endpoint.id },
            }] });
            const claims = [];
            for (let index = 0; index < 5; index++) {
                claims.push(await claimPluginWebhookDeliveryV1({ accountId: account.id, machine: {
                    machineId: "machine-1", machineInstallationId: "installation-1",
                } }));
            }
            const claim = claims.find(row => row.kind === "delivery" && row.deliveryId === delivery.id);
            if (claim?.kind !== "delivery") throw new Error("Expected the enrolled installation to claim the wake delivery");
            const envelope = StoredPluginWebhookDeliveryContentV1Schema.parse(claim.envelope);
            const content = envelope.t === "plain" ? envelope.v : PluginWebhookDeliveryContentV1Schema.parse(JSON.parse(
                new TextDecoder().decode(openBoxBundle({
                    bundle: decodeBase64(envelope.c, "base64"), recipientSecretKeyOrSeed: contentKey.secretKey,
                }) ?? new Uint8Array()),
            ));
            const http = createFetchPluginHttpRuntime(globalThis.fetch);
            // The daemon opens its current connection and performs a separate provider read.
            fetchResend.mockResolvedValueOnce(Response.json({
                object: "email", id: "a2", message_id: "<a2@example.test>", from: sender, to: [receivingAddress],
                authentication: { dmarc: "fail" },
            }));
            const kit = await createPluginTestkit({ manifest: emailPlugin.manifest, module: emailPlugin });
            try {
                const receive = kit.registration("actions", EMAIL_CHANNEL_ACTION_IDS.resendWebhook);
                const readReceipt = kit.registration("actions", EMAIL_CHANNEL_ACTION_IDS.resendReceiptRead);
                if (!receive || !readReceipt) throw new Error("Missing registered daemon Email handlers");
                const connection = {
                    v: 1, connectionId, credentialRef: ref, providerConnectionKey: `email:${mailbox}`, providerConfigVersion: 1,
                    enabled: true, deletionState: "none", authorityEpoch: 1,
                    providerConfig: {
                        mailbox, resendInbound: true, resendReceivingAddress: receivingAddress,
                        transport: { pluginId: "acme.email.fixture", contributionId: "fixture" }, transportConfig: {},
                        trustStrategy: { kind: "authenticationResults", authservId: "mx.example.test" },
                    },
                };
                const credentialContext = {
                    signal: new AbortController().signal, surface: "plugin",
                    caller: { kind: "plugin", pluginId: emailPlugin.manifest.id },
                    services: { connectedAccounts: { materialize: async () => ({ kind: "environment", env: {
                        HAPPIER_EMAIL_RESEND_API_KEY: apiKey,
                    } }) }, http },
                } as unknown as PluginInvocationContext;
                const execute = async (action: { localId: string }, input: JsonValue) => {
                    if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead) {
                        expect(input).toMatchObject({ connectionId, webhookEndpointId: endpoint.id });
                        return { [connectionId]: connection };
                    }
                    if (action.localId === EMAIL_CHANNEL_ACTION_IDS.resendReceiptRead) {
                        expect(input).toMatchObject({ credentialRef: ref, emailId: "a2", recipient: receivingAddress });
                        return await readReceipt(input, credentialContext);
                    }
                    throw new Error(`Unexpected daemon service call: ${action.localId}`);
                };
                await expect(receive({
                    v: 1, endpoint: {
                        webhookContribution: claim.endpoint.webhookContribution,
                        sourceInstanceId: claim.endpoint.sourceInstanceId,
                        webhookEndpointId: claim.endpoint.webhookEndpointId,
                    },
                    delivery: { deliveryId: claim.deliveryId, attempt: claim.attempt, replay: claim.replay,
                        receivedAtMs: claim.receivedAtMs, providerDeliveryId: content.verified.providerDeliveryId },
                    request: { contentType: content.contentType, headers: content.headers,
                        rawBodyBytes: content.rawBodyBytes, rawBodyBase64: content.rawBodyBase64 },
                    verified: { verifier: content.verified.verifier },
                }, {
                    signal: credentialContext.signal, surface: "plugin",
                    caller: { kind: "host", domain: "ingress", originSurface: "webhook", contribution: {
                        id: EMAIL_RESEND_WEBHOOK_ID, qualifiedId: `${emailPlugin.manifest.id}/${EMAIL_RESEND_WEBHOOK_ID}`,
                    } },
                    services: { actions: { execute } },
                } as unknown as PluginInvocationContext)).resolves.toEqual({ kind: "settled", disposition: "ignored" });
            } finally { await kit.dispose(); }
            expect((await post("a4")).statusCode).toBe(202);
            await expect(wakeChange()).resolves.toEqual(firstWake);
            const renewed = await update(2, { ...grant, cloudSessionEmailEndpoints: pair(renewedAddress) });
            expect(renewed.statusCode, renewed.body).toBe(200);
            expect((await post("a5")).statusCode).toBe(202);
            const renewedWake = await wakeChange();
            expect(renewedWake).not.toEqual(firstWake);
            const withdrawn = await update(3, { ...base, hostedWorkerConsents: [] });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expect((await post("a3")).statusCode).toBe(202);
            await expect(wakeChange()).resolves.toEqual(renewedWake);
            expect(fetchResend).toHaveBeenCalledTimes(8);
            expect(JSON.stringify(await db.pluginWebhookDelivery.findMany({ select: { payload: true } }))).not.toContain("private-fetched-body-fixture");
        } finally {
            vi.unstubAllGlobals();
            await app.close();
        }
    });

    it("refuses signed shared Slack events after Pro lapse, then admits resumption without an add-on read", async () => {
        const { account, route, endpoint } = await seedCurrentTarget("slack_events_hmac_v1");
        const { managed } = await seedStoppedWakeTarget(account.id);
        Object.assign(process.env, {
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 0, teams: null, supporter: null,
                plans: [{ id: "pro", name: "Pro", prices: [{ interval: "month", amountMinor: 1900, currency: "usd" }],
                    limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
                        pinnedSessions: null, artifactStorageBytes: null, hostedIngressEventsPerMonth: 10,
                        includedManagedServers: 1, includedServerMonitors: 1 } }],
                alwaysOn: { planId: "pro", managedServers: { polarProductId: randomUUID(), amountMinor: 400 },
                    serverMonitors: { polarProductId: randomUUID(), amountMinor: 900 } },
            }),
        });
        await db.pluginWebhookRoute.update({ where: { id: route.id }, data: {
            routingKind: "providerInstallation", currentCredentialId: null, accountEndpointId: null,
            operatorPluginId: "acme.github", operatorWebhookContributionId: "github-events",
        } });
        await db.pluginWebhookEndpoint.update({ where: { id: endpoint.id }, data: {
            routingKind: "providerInstallation", setupKind: "slackSharedInstallationV1",
            providerInstallationId: slackProviderInstallationIdV1("T123", "A123"),
            routingPolicy: { kind: "slackSenderAllowListV1", allowedSenderIds: ["UALLOWED"] },
        } });
        await createInitialPluginWebhookCredentialV1({ routeId: route.id, credentialVersionId: "slack-signed-fixture", secret: "shared-slack-secret" });
        const app = createAuthenticatedTestApp();
        registerPluginWebhookIngressRoute(app, {
            env: { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" },
            distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
        });
        const post = (eventId: string, user: string) => {
            const payload = JSON.stringify({ type: "event_callback", event_id: eventId, team_id: "T123", api_app_id: "A123",
                event: { type: "message", user } });
            const timestamp = String(Math.floor(Date.now() / 1_000));
            const signature = createHmac("sha256", "shared-slack-secret").update(`v0:${timestamp}:${payload}`).digest("hex");
            return app.inject({ method: "POST", url: `/v1/plugins/webhooks/${route.opaqueRouteId}`, payload, headers: {
                "content-type": "application/json", "x-slack-request-timestamp": timestamp, "x-slack-signature": `v0=${signature}`,
            } });
        };
        try {
            await db.account.update({ where: { id: account.id }, data: { plan: "pro", planSource: "manual", planEndsAt: new Date(0) } });
            expect((await post("EvLAPSED", "UALLOWED")).statusCode).toBe(403);
            await expectHostedDeliveryEffects(account.id, managed.id, 0);
            await db.account.update({ where: { id: account.id }, data: { planEndsAt: null } });
            expect((await post("EvREMOVED", "UINSTALLER")).statusCode).toBe(401);
            await expectHostedDeliveryEffects(account.id, managed.id, 0);

            const operations: string[] = [];
            const stopObserving = observeSqliteRequests({ before: ({ action, model, args }) => {
                if (model === "SimpleCache" && action === "findUnique"
                    && JSON.stringify(args).includes(`billing.polar-monthly-add-ons.v1:${account.id}`)) operations.push(action);
            } });
            const response = await post("EvLAPSED", "UALLOWED").finally(stopObserving);
            expect(response.statusCode).toBe(202);
            await expectHostedDeliveryEffects(account.id, managed.id, 1);
            expect(operations).toEqual([]);
        } finally {
            await app.close();
        }
    });

    it.each(["github", "slack", "slack with a partial startup configuration"] as const)("keeps the original %s connection delivering when the Home changes its signing secret", async (provider) => {
        const github = provider === "github";
        const verifierKind = github ? "github_hmac_sha256_v1" : "slack_events_hmac_v1";
        const { account, route, endpoint } = await seedCurrentTarget(verifierKind);
        const { pluginId, localId } = github ? GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 : SLACK_APP_WEBHOOK_CONTRIBUTION_V1;
        const oldSecret = randomBytes(32).toString("base64url");
        const newSecret = randomBytes(32).toString("base64url");
        const env = {
            HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_ALWAYS_ON_SLACK_APP_ID: "A123",
            HAPPIER_ALWAYS_ON_SLACK_CLIENT_ID: "123.456",
            HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET: "fixture",
            HAPPIER_ALWAYS_ON_SLACK_BOT_SCOPES: "chat:write",
            HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID: route.opaqueRouteId,
            HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET: oldSecret,
        };
        harness!.resetEnv(env);
        await db.account.update({ where: { id: account.id }, data: { homeRole: "owner", status: "active" } });
        await db.accountPluginIntent.updateMany({ where: { accountId: account.id }, data: { pluginId } });
        await db.accountPluginRelease.updateMany({ where: { accountId: account.id }, data: {
            pluginId, normalizedManifest: { ...RELEASE_FACTS.normalizedManifest, id: pluginId, contributes: {
                ...RELEASE_FACTS.normalizedManifest.contributes,
                webhooks: [{ id: localId, title: "Events", verifier: { kind: verifierKind, routing: "providerInstallation" },
                    handlerAction: { localId: "handle-webhook" } }],
            } },
        } });
        await db.pluginMachineMaterialization.updateMany({ where: { accountId: account.id }, data: { pluginId } });
        await db.pluginWebhookRoute.update({ where: { id: route.id }, data: {
            routingKind: "providerInstallation", currentCredentialId: null, accountEndpointId: null,
            operatorPluginId: pluginId, operatorWebhookContributionId: localId,
        } });
        await db.pluginWebhookEndpoint.update({ where: { id: endpoint.id }, data: {
            pluginId, webhookContributionId: localId, routingKind: "providerInstallation",
            setupKind: github ? "githubSharedInstallationV1" : "slackSharedInstallationV1",
            providerInstallationId: github ? "123" : slackProviderInstallationIdV1("T123", "A123"),
            ...(github ? {} : { routingPolicy: { kind: "slackSenderAllowListV1", allowedSenderIds: ["UALLOWED"] } }),
        } });
        await createInitialPluginWebhookCredentialV1({ routeId: route.id, credentialVersionId: "installed", secret: oldSecret });

        const home = createAuthenticatedTestApp();
        registerPluginWebhookEndpointRoutes(home, undefined, env, { authorizeSharedInstallation: authorizeSharedInstallationV1 });
        registerPluginWebhookIngressRoute(home, {
            env, distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
        });
        const post = (deliveryId: string, secret: string) => {
            const payload = JSON.stringify(github ? { installation: { id: 123 }, action: "opened" } : {
                type: "event_callback", event_id: deliveryId, team_id: "T123", api_app_id: "A123", event: { type: "message", user: "UALLOWED" },
            });
            const timestamp = String(Math.floor(Date.now() / 1_000));
            const signature = createHmac("sha256", secret).update(github ? payload : `v0:${timestamp}:${payload}`).digest("hex");
            return home.inject({ method: "POST", url: `/v1/plugins/webhooks/${route.opaqueRouteId}`, payload, headers: {
                "content-type": "application/json",
                ...(github ? { "x-hub-signature-256": `sha256=${signature}`, "x-github-delivery": deliveryId, "x-github-event": "issues" }
                    : { "x-slack-request-timestamp": timestamp, "x-slack-signature": `v0=${signature}` }),
            } });
        };
        const status = async () => {
            const response = await home.inject({ method: "POST", url: PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1,
                headers: { "x-test-user-id": account.id }, payload: { pageSize: 10 } });
            expect(response.statusCode).toBe(200);
            return response.json().endpoints.find((row: { webhookEndpointId: string }) => row.webhookEndpointId === endpoint.id);
        };
        const loadSlack = async (secret: string, appClientSecret = env.HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET) => {
            const loader = createAuthenticatedTestApp();
            registerSlackSharedInstallationOAuthRoutes(loader, { env: { ...env,
                HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET: secret, HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET: appClientSecret,
            } });
            try { await loader.ready(); } finally { await loader.close(); }
        };
        try {
            expect((await post("delivery-before", oldSecret)).statusCode).toBe(202);
            expect(await status()).toMatchObject({ readiness: "ready" });
            if (github) {
                const created = await createHomeGitHubAppRegistration({
                    actorAccountId: account.id,
                    input: { githubHost: "https://github.com", githubAppId: 123n, githubClientId: "fixture-app",
                        // The registration can hold the new secret while the route still has the old one.
                        secrets: { v: 1, webhookSecret: newSecret } },
                });
                if (created.status !== "created") throw new Error(`Registration setup failed: ${created.status}`);
                harness!.resetEnv({ ...env, HAPPIER_ALWAYS_ON_GITHUB_APP_REGISTRATION_ID: created.registration.id,
                    HAPPIER_ALWAYS_ON_GITHUB_WEBHOOK_ROUTE_ID: route.opaqueRouteId });
                expect(await updateHomeGitHubAppRegistration({ actorAccountId: account.id, registrationId: created.registration.id,
                    expectedRevision: created.registration.revision, patch: { secrets: { webhookSecret: newSecret } },
                })).toMatchObject({ status: "updated" });
            } else {
                await loadSlack(newSecret);
            }
            expect((await post("delivery-overlap", oldSecret)).statusCode).toBe(202);
            expect(await status()).toMatchObject({ readiness: "providerConfirmationRequired" });
            if (provider === "slack with a partial startup configuration") {
                const partialSecret = randomBytes(32).toString("base64url");
                await loadSlack(partialSecret, "");
                expect(await status()).toMatchObject({ readiness: "providerConfirmationRequired" });
                expect((await post("unconfigured-signing-secret", partialSecret)).statusCode).toBe(401);
            }
            expect((await post("delivery-after", newSecret)).statusCode).toBe(202);
            expect(await status()).toMatchObject({ readiness: "ready" });
            const writes: string[] = [];
            const stopObserving = observeSqliteRequests({ before: ({ model, action }) => {
                if (model?.startsWith("PluginWebhook") && /^(create|update|delete|upsert)/.test(action)) writes.push(action);
            } });
            try {
                if (!github) await loadSlack(newSecret);
            } finally { stopObserving(); }
            expect(writes).toEqual([]);
            expect(await db.pluginWebhookDelivery.findMany({ select: { endpointId: true } })).toEqual(
                Array.from({ length: 3 }, () => ({ endpointId: endpoint.id })),
            );
        } finally { await home.close(); }
    });

    async function seedAdditionalTarget(
        machineId: string,
        installationId: string,
        materializationId: string,
        target = { accountId: "account-delivery", pluginId: "acme.github", version: "1.0.0" },
    ) {
        await db.machine.create({
            data: {
                id: machineId,
                accountId: target.accountId,
                metadata: "{}",
                installationId,
                pluginMaterializationRevision: 1n,
                operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: target.accountId,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId,
                materializationId,
                pluginId: target.pluginId,
                version: target.version,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: RELEASE_FACTS.archiveDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: NOW,
            },
        });
    }

    async function moveEndpointTarget(params: Readonly<{
        revision: number;
        previous: Readonly<{ machineId: string; machineInstallationId: string; materializationId: string }>;
        next: Readonly<{ machineId: string; machineInstallationId: string; materializationId: string }>;
    }>) {
        await db.pluginWebhookEndpoint.update({
            where: { id: "wh_ep_AAECAwQFBgcICQoLDA0ODw" },
            data: {
                previousTargetMachineId: params.previous.machineId,
                previousTargetMachineInstallationId: params.previous.machineInstallationId,
                previousTargetMaterializationId: params.previous.materializationId,
                previousTargetPluginVersion: "1.0.0",
                targetMachineId: params.next.machineId,
                targetMachineInstallationId: params.next.machineInstallationId,
                targetMaterializationId: params.next.materializationId,
                targetPluginVersion: "1.0.0",
                revision: params.revision,
            },
        });
    }

    function admissionParams(endpointRevision = 1) {
        return {
            endpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
            expectedEndpointRevision: endpointRevision,
            routeId: "route-delivery",
            verifierKind: "github_hmac_sha256_v1" as const,
            credentialVersionId: "credential-1",
            deliveryIdentityDigest: "a".repeat(64),
            stored: PLAIN_STORED,
            now: NOW,
        };
    }

    async function readWebhookChange() {
        return await db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: "account-delivery",
                    kind: "pluginDomain",
                    entityId: "pluginDomain/acme.github/webhook",
                },
            },
            select: { cursor: true, hint: true },
        });
    }

    async function seedManagedWebhook() {
        const { account, route, endpoint } = await seedCurrentTarget();
        await db.pluginWebhookEndpoint.update({
            where: { id: endpoint.id },
            data: { ensureIdempotencyKey: managedGithubEndpointKey("42"),
                sourceInstanceId: "github:repository:42", providerRepositoryHookId: "123" },
        });
        const automationId = "managed-automation";
        const eventRef = { pluginId: "acme.github", localId: "push" };
        const triggerRows = ["managed-trigger-first", "managed-trigger-last"].map(id => {
            const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
            const definitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, automationId, triggerId: AutomationTriggerIdSchema.parse(id), triggerRevision: 0,
                    triggerKind: "pluginEvent", eventRef, sourceSelectorId },
                definition: { v: 1, sourceInstanceId: "github:repository:42", sourceConfig: {}, displayLabel: "example/app",
                    filter: null, maximumObservationAgeMs: null },
            });
            return { id, kind: "pluginEvent" as const, eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId,
                sourceSelectorId, sourceContractVersion: 1, definitionEnvelope: JSON.stringify(definitionEnvelope),
                webhookEndpointId: endpoint.id, observationTransport: "checkpointedPull" as const,
                watcherMachineId: "machine-1", watcherMachineInstallationId: "installation-1",
                watcherPluginId: "acme.github", watcherMaterializationId: "materialization-1" };
        });
        const automation = await db.automation.create({
            data: { id: automationId, accountId: account.id, name: "Deploy", templateCiphertext: "{}",
                triggers: { create: triggerRows } },
            include: { triggers: true },
        });
        return { account, route, endpoint, triggers: automation.triggers };
    }

    it.each(["removed", "unavailable"] as const)("retires the route after the last consumer even when GitHub removal is %s", async (outcome) => {
        const { account, route, triggers: [first, last] } = await seedManagedWebhook();
        let deleted = 0;
        const remove = (consumer: typeof first) => removeUnusedManagedRepositoryWebhook({
            accountId: account.id, consumer,
            async forward({ operation }) {
                expect(operation).toMatchObject({ kind: "remove", hookId: "123", repositoryId: "42" });
                expect(await db.pluginWebhookRoute.findUnique({ where: { id: route.id } })).toMatchObject({ enabled: false });
                deleted++;
                return outcome === "removed" ? { kind: "removed" }
                    : { kind: "unavailable", code: "github_webhook_removal_refused" };
            },
        });
        await db.automationTrigger.delete({ where: { id: first.id } });
        await expect(remove(first)).resolves.toEqual({ kind: "retained" });
        expect(deleted).toBe(0);
        await db.automationTrigger.delete({ where: { id: last.id } });
        await expect(remove(last)).resolves.toEqual(outcome === "removed" ? { kind: "removed" }
            : { kind: "unavailable", code: "github_webhook_removal_refused" });
        expect(await db.pluginWebhookRoute.findUnique({ where: { id: route.id } })).toMatchObject({ enabled: false });
        await expect(remove(last)).resolves.toEqual({ kind: "retained" });
        expect(deleted).toBe(1);
    });

    it("keeps a webhook that another trigger still uses when GitHub refuses to drop its pull request events", async () => {
        const { account, endpoint, triggers: [consumer] } = await seedManagedWebhook();
        const operations: string[] = [];
        const eventRef = { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 };
        const definitionEnvelope = JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, automationId: consumer.automationId, triggerId: AutomationTriggerIdSchema.parse(consumer.id),
                triggerRevision: consumer.revision, triggerKind: "pluginEvent", eventRef,
                sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(consumer.sourceSelectorId) },
            definition: { v: 1, sourceInstanceId: "github:repository:42", sourceConfig: {}, displayLabel: "example/app",
                filter: null, maximumObservationAgeMs: null },
        }));
        await db.automationTrigger.delete({ where: { id: consumer.id } });
        await expect(removeUnusedManagedRepositoryWebhook({
            accountId: account.id,
            consumer: { ...consumer, eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, definitionEnvelope },
            async forward({ operation }) {
                operations.push(operation.kind);
                return { kind: "unavailable", code: "connected_service_credential_scope_missing" };
            },
        })).resolves.toEqual({ kind: "retained" });
        expect(operations).toEqual(["unsubscribePullRequests"]);
        expect(await db.pluginWebhookEndpoint.findUnique({ where: { id: endpoint.id } })).toMatchObject({ enabled: true });
    });

    it("removes the preview webhook after the Environment tombstone commits", async () => {
        const { account, endpoint, triggers } = await seedManagedWebhook();
        const project = await db.projectSource.create({ data: {
            name: 'Preview app', createdByAccountId: account.id, owner: { kind: 'account', accountId: account.id }, audience: [], attachments: [],
        } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: account.id,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: project.id,
            createdByAccountId: account.id, controllerMachineId: 'machine-1', protection: 'production',
            purpose: 'standard', deployerMode: 'managers', contentArtifactId: artifact.id,
            contentHeaderVersion: 1, contentBodyVersion: 1 } });
        await db.automation.update({ where: { id: triggers[0].automationId }, data: {
            deploymentEnvironmentId: environment.id, deploymentPreviewRole: 'preview_admission',
        } });
        const eventRef = { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 };
        const now = new Date();
        for (const trigger of triggers) {
            const definitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, automationId: trigger.automationId, triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                    triggerRevision: trigger.revision, triggerKind: 'pluginEvent', eventRef,
                    sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(trigger.sourceSelectorId) },
                definition: { v: 1, sourceInstanceId: 'github:repository:42', sourceConfig: {}, displayLabel: 'example/app',
                    filter: null, maximumObservationAgeMs: null },
            });
            await db.automationTrigger.update({ where: { id: trigger.id }, data: {
                eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, definitionEnvelope: JSON.stringify(definitionEnvelope),
            } });
        }
        const source = sourceFromRow(project);
        if (!source.success) throw source.error;
        const operations: unknown[] = [];
        const forwardManagedWebhook: ForwardManagedPluginWebhookOperation = async ({ operation, target }) => {
            operations.push({ operation, target,
                deleted: (await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.id } })).deletedAt });
            return { kind: 'removed' };
        };
        const revision = await inTx(tx => removeAdmittedDeploymentEnvironmentInTx(tx, {
            environment, source: source.data, now, forwardManagedWebhook,
        }));
        expect(revision).toBe(environment.revision + 1);
        await vi.waitFor(async () => {
            expect(await db.pluginWebhookEndpoint.findUnique({ where: { id: endpoint.id } })).toMatchObject({ enabled: false });
        });
        expect(operations).toEqual([{
            operation: expect.objectContaining({ kind: 'remove', hookId: '123', repositoryId: '42' }),
            target: { accountId: account.id, machineId: 'machine-1', installationId: 'installation-1' },
            deleted: now,
        }]);
    });

    it("retires a managed route when editing its last polling trigger clears the attachment", async () => {
        const { account, route, endpoint, triggers: [first, last] } = await seedManagedWebhook();
        await db.automationTrigger.delete({ where: { id: first.id } });
        const consumers: Parameters<typeof removeUnusedManagedRepositoryWebhook>[0]["consumer"][] = [];
        const mutation = {
            accountId: account.id, automationId: last.automationId, triggerId: last.id,
            expectedRevision: last.revision, enabled: false,
            trigger: { kind: "schedule", schedule: { kind: "interval", scheduleExpr: null, everyMs: 60_000, timezone: null } },
            onDeletedWebhookConsumer: (consumer: (typeof consumers)[number]) => { consumers.push(consumer); },
        } as const;
        const result = await updateAutomationTrigger(mutation);
        expect(result?.triggers.find(trigger => trigger.id === last.id)).toMatchObject({ webhookEndpointId: null });
        for (const consumer of consumers) {
            await removeUnusedManagedRepositoryWebhook({ accountId: account.id, consumer,
                async forward() { return { kind: "removed" }; } });
        }
        expect(await db.pluginWebhookEndpoint.findUnique({ where: { id: endpoint.id } })).toMatchObject({ enabled: false });
        expect(await db.pluginWebhookRoute.findUnique({ where: { id: route.id } })).toMatchObject({ enabled: false });
    });

    it("lets the owner manually retire a managed route with no live consumer", async () => {
        const { account, route, endpoint, triggers } = await seedManagedWebhook();
        await db.automationTrigger.deleteMany({
            where: { id: { in: triggers.map(trigger => trigger.id) } },
        });
        await revokePluginWebhookEndpointV1({ accountId: account.id, webhookEndpointId: endpoint.id,
            expectedRevision: endpoint.revision, idempotencyKey: "manual-recovery" });
        expect(await db.pluginWebhookRoute.findUnique({ where: { id: route.id } })).toMatchObject({ enabled: false });
    });

    it("commits one frozen exact-target envelope before scheduling a content-free wake", async () => {
        await seedCurrentTarget();
        const wake = vi.fn();
        const admission = admissionParams();

        await expect(admitPluginWebhookDeliveryV1({ ...admission, onCommittedWake: wake }))
            .resolves.toMatchObject({ kind: "admitted", deliveryId: expect.any(String) });
        expect(wake).toHaveBeenCalledTimes(1);
        const row = await db.pluginWebhookDelivery.findUniqueOrThrow({
            where: { deliveryIdentityDigest: "a".repeat(64) },
        });
        expect(row).toMatchObject({
            accountId: "account-delivery",
            endpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
            targetMachineId: "machine-1",
            targetMachineInstallationId: "installation-1",
            targetMaterializationId: "materialization-1",
            targetPluginId: "acme.github",
            targetPluginVersion: "1.0.0",
            endpointRevision: 1,
            endpointWebhookContributionId: "github-events",
            endpointHandlerActionId: "handle-webhook",
            endpointSourceInstanceId: "source-1",
            state: "queued",
            attemptCount: 0,
            replayCount: 0,
            metadataDeleteAt: new Date("2026-08-17T00:00:00.000Z"),
            payload: admission.stored.envelope,
            payloadBytes: BigInt(admission.stored.payloadBytes),
        });
        await expect(readWebhookChange()).resolves.toEqual({
            cursor: expect.any(Number),
            hint: { pluginDomain: "webhook", pluginId: "acme.github" },
        });
    });

    it.each(["retargeted", "live", "retired"] as const)("withdraws the exact private GitHub credential (%s)", async (lifecycle) => {
        const retired = lifecycle === "retired";
        const { account, route, endpoint } = await seedCurrentTarget();
        const legacySecret = 'legacy-home-github-test-key';
        await rotatePluginWebhookCredentialV1({ routeId: route.id, credentialVersionId: 'legacy-home', secret: legacySecret });
        expect(await db.pluginWebhookCredential.count({ where: { routeId: route.id } })).toBe(2);

        const storage = await createBrokerTestDatabase();
        const signingSeed = randomBytes(32);
        const submitToken = randomBytes(32).toString("base64url");
        const origin = "https://private-broker.test";
        const binding = { brokerId: "private-webhook", homeId: SERVER_IDENTITY_ID, accountId: account.id,
            projectId: account.id, tenantId: account.id, resourceId: "broker:github-webhook", resourceRevision: 1 };
        const target = { provider: "github-hmac" as const, routeId: route.id,
            endpointId: endpoint.id, endpointRevision: endpoint.revision };
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId: "webhook-key", publicKey, privateKey };
        const proofLifetimeMs = 60_000;
        let closeBroker: (() => Promise<void>) | undefined;
        const home = createAuthenticatedTestApp();
        const webhookEnv = { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" };

        try {
            registerPluginWebhookEndpointRoutes(home, undefined, webhookEnv);
            registerPluginWebhookIngressRoute(home, {
                env: webhookEnv,
                distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
            });
            await registerPrivateBrokerCredential(storage.url, { binding, target, proofLifetimeMs,
                webhookSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), "base64url") });
            const broker = await createPrivateDeploymentBroker({ databaseUrl: storage.url, brokerId: binding.brokerId,
                submissionTokens: [{ homeId: binding.homeId, token: submitToken }], key });
            closeBroker = broker.close;
            vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "https://happier.example");
            vi.stubEnv("HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN", origin);
            vi.stubEnv("HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN", submitToken);
            vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
                expect(input.origin).toBe(origin);
                const result = await broker.app.inject({ method: "POST", url: input.pathname,
                    headers: Object.fromEntries(new Headers(init.headers)), payload: String(init.body) });
                return new Response(result.body, { status: result.statusCode });
            });
            const secret = randomBytes(32).toString("base64url");
            const sign = async (operation: "webhook.enroll" | "webhook.rotate" | "webhook.withdraw",
                resourceRevision: number, signingSecret = secret, enrolledBinding = binding, enrolledTarget = target) => {
                const issuedAt = Date.now();
                const scope = { ...enrolledBinding, resourceRevision };
                const request = { ...scope, ...enrolledTarget, issuedAt, expiresAt: issuedAt + proofLifetimeMs,
                    ...(operation === "webhook.withdraw" ? { operation } : {
                        operation, envelope: await sealPrivateBrokerCredentialV1(key, scope, signingSecret, randomBytes),
                    }) };
                const signature = encodeBase64(await signAccountMlDsa65(createPrivateWebhookSigningInputV1(request),
                    signingSeed, randomBytes), "base64url");
                return SignedPrivateWebhookCredentialV1Schema.parse({ request, signature });
            };
            const credential = (accountId: string, payload: Awaited<ReturnType<typeof sign>>) => home.inject({
                method: "POST", url: HOME_PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1,
                headers: { "x-test-user-id": accountId, "content-type": "application/json" }, payload,
            });
            const enrollment = await sign("webhook.enroll", 1);
            const foreign = await credential("another-account", enrollment);
            expect(foreign.statusCode).toBe(403);
            expect(foreign.json()).toMatchObject({ ok: false, errorCode: "broker_signer_unavailable" });
            const enrolled = await credential(account.id, enrollment);
            expect(enrolled.statusCode).toBe(200);
            expect(enrolled.json()).toEqual({ ok: true });
            expect((await credential(account.id, enrollment)).statusCode).toBe(200);
            expect(await db.pluginWebhookCredential.count({ where: { routeId: route.id } })).toBe(0);
            expect(await db.pluginWebhookRoute.findUnique({ where: { id: route.id } })).toMatchObject({
                currentCredentialId: null, previousCredentialId: null,
                privateBrokerCredential: { active: true, reference: { ...binding, ...target } },
            });
            const rawBody = Buffer.from('{"action":"opened","issue":{"id":17}}');
            const send = (signingSecret: string, deliveryId: string, bytes = rawBody, signedBytes = bytes) => home.inject({
                method: "POST", url: `/v1/plugins/webhooks/${route.opaqueRouteId}`,
                payload: bytes,
                headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", signingSecret).update(signedBytes).digest("hex")}`,
                    "x-github-delivery": deliveryId, "x-github-event": "issues", "content-type": "application/json" },
            });
            const replies = await Promise.all([send(secret, "delivery-1"), send(secret, "delivery-2")]);
            const occurrenceId = createHash("sha256").update(rawBody).digest("hex");
            const digest = createPluginWebhookDeliveryIdentityDigestV1({ verifierKind: "github_hmac_sha256_v1",
                routeId: route.id, providerDeliveryId: occurrenceId });
            const rows = await db.pluginWebhookDelivery.findMany({ where: { endpointId: endpoint.id },
                select: { id: true, deliveryIdentityDigest: true } });
            expect(rows).toEqual([{ id: expect.any(String), deliveryIdentityDigest: digest }]);
            expect(replies.some(response => response.statusCode === 202)).toBe(true);
            for (const response of replies) {
                if (response.statusCode === 202) continue;
                // The public ingress owner can ask the provider to retry during contention.
                expect(response.statusCode).toBe(503);
                expect(response.headers["retry-after"]).toMatch(/^[1-9][0-9]*$/u);
            }
            expect((await send(secret, "delivery-retry")).statusCode).toBe(202);
            expect(await db.pluginWebhookDelivery.findMany({ where: { endpointId: endpoint.id },
                select: { id: true, deliveryIdentityDigest: true } })).toEqual(rows);
            expect((await send(secret, "delivery-3", Buffer.from('{"action":"closed"}'), rawBody)).statusCode).toBe(401);
            expect((await send(legacySecret, "delivery-4")).statusCode).toBe(401);

            let activeRevision = 1;
            let activeSecret = secret;
            if (retired) {
                await revokePluginWebhookEndpointV1({ accountId: account.id, webhookEndpointId: endpoint.id,
                    expectedRevision: endpoint.revision, idempotencyKey: "retire-public-before-private" });
            } else if (lifecycle === "retargeted") {
                const nextTarget = { machineId: "machine-2", materializationId: "materialization-2", pluginId: "acme.github" };
                await seedAdditionalTarget(nextTarget.machineId, "installation-2", nextTarget.materializationId);
                await expect(retargetPluginWebhookEndpointV1({ accountId: account.id, webhookEndpointId: endpoint.id,
                    expectedRevision: endpoint.revision, idempotencyKey: "retarget-private-webhook",
                    target: { materialization: nextTarget, machineInstallationId: "installation-2", pluginVersion: "1.0.0" },
                })).resolves.toMatchObject({ kind: "retargeted", revision: endpoint.revision + 1 });

                const retargeted = Buffer.from('{"action":"opened","issue":{"id":18}}');
                const afterMove = await send(secret, "delivery-retargeted", retargeted);
                expect(afterMove.statusCode, afterMove.body).toBe(202);
                const retargetedDigest = createPluginWebhookDeliveryIdentityDigestV1({ verifierKind: "github_hmac_sha256_v1",
                    routeId: route.id, providerDeliveryId: createHash("sha256").update(retargeted).digest("hex") });
                await expect(db.pluginWebhookDelivery.findUniqueOrThrow({ where: { deliveryIdentityDigest: retargetedDigest } }))
                    .resolves.toMatchObject({ targetMachineId: nextTarget.machineId, targetMaterializationId: nextTarget.materializationId });

                activeRevision = 2;
                activeSecret = randomBytes(32).toString("base64url");
                const rotation = await credential(account.id, await sign("webhook.rotate", activeRevision, activeSecret));
                expect(rotation.statusCode, rotation.body).toBe(200);
                const rotated = Buffer.from('{"action":"opened","issue":{"id":19}}');
                expect((await send(secret, "delivery-old-signing-secret", rotated)).statusCode).toBe(401);
                expect((await send(activeSecret, "delivery-rotated", rotated)).statusCode).toBe(202);
            }
            const withdrawal = await sign("webhook.withdraw", activeRevision);
            const withdrawn = await credential(account.id, withdrawal);
            expect(withdrawn.statusCode).toBe(200);
            expect(withdrawn.json()).toEqual({ ok: true });
            expect((await credential(account.id, withdrawal)).statusCode).toBe(200);
            const { rows: privateRows } = await storage.database.query(
                "SELECT revision::text AS revision, withdrawn, envelope IS NULL AS cleared FROM broker_credential_binding WHERE resource_id = $1",
                [binding.resourceId],
            );
            expect(privateRows).toMatchObject([{ revision: String(activeRevision + 1), withdrawn: true, cleared: true }]);
            if (retired) {
                const status = await home.inject({ method: "POST", url: PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1,
                    headers: { "x-test-user-id": account.id, "content-type": "application/json" }, payload: { pageSize: 10 } });
                expect(status.statusCode, status.body).toBe(200);
                expect(status.json().endpoints.filter((row: { webhookEndpointId: string; privateCredential?: { status: string } }) =>
                    row.webhookEndpointId === endpoint.id && row.privateCredential?.status === "available")).toEqual([]);
            } else {
                expect((await send(activeSecret, "delivery-1")).statusCode).toBe(401);
                expect((await send(legacySecret, "delivery-1")).statusCode).toBe(401);

                const status = await home.inject({ method: "POST", url: PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1,
                    headers: { "x-test-user-id": account.id, "content-type": "application/json" }, payload: { pageSize: 10 } });
                expect(status.statusCode, status.body).toBe(200);
                expect(status.json().endpoints).toContainEqual(expect.objectContaining({
                    webhookEndpointId: endpoint.id, privateCredential: { status: "available", reEnrollment: true },
                }));
                expect((await credential(account.id, enrollment)).statusCode).toBe(409);

                const replacementBinding = { ...binding, resourceId: "broker:github-webhook-replacement" };
                const replacementTarget = { ...target, endpointRevision: endpoint.revision + (lifecycle === "retargeted" ? 1 : 0) };
                await registerPrivateBrokerCredential(storage.url, { binding: replacementBinding, target: replacementTarget, proofLifetimeMs,
                    webhookSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), "base64url") });
                const replacementSecret = randomBytes(32).toString("base64url");
                const replacement = await sign("webhook.enroll", 1, replacementSecret, replacementBinding, replacementTarget);
                const reenrolled = await credential(account.id, replacement);
                expect(reenrolled.statusCode, reenrolled.body).toBe(200);
                expect((await credential(account.id, withdrawal)).statusCode).toBe(200);
                const newDelivery = Buffer.from('{"action":"opened","issue":{"id":20}}');
                expect((await send(activeSecret, "delivery-old-after-reenrollment", newDelivery)).statusCode).toBe(401);
                expect((await send(replacementSecret, "delivery-after-reenrollment", newDelivery)).statusCode).toBe(202);
            }
        } finally {
            await home.close();
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
            signingSeed.fill(0);
            await closeBroker?.();
            await storage.close();
        }
    }, 60_000);

    it.each([false, true])("routes verified ingress through durable admission (managed GitHub hook: %s)", async (managed) => {
        const { account, endpoint } = await seedCurrentTarget();
        const triggerId = "managed-trigger";
        if (managed) {
            await db.pluginWebhookEndpoint.update({
                where: { id: endpoint.id }, data: { providerRepositoryHookId: "42" },
            });
            await db.automation.create({ data: {
                id: "managed-automation", accountId: account.id, name: "Deploy", templateCiphertext: "{}",
                triggers: { create: {
                    id: triggerId, kind: "pluginEvent", eventPluginId: "acme.github", eventLocalId: "push",
                    sourceSelectorId: "managed-source", sourceContractVersion: 1, observationTransport: "checkpointedPull",
                    webhookEndpointId: endpoint.id, definitionEnvelope: "{}",
                    watcherMachineId: "machine-1", watcherMachineInstallationId: "installation-1",
                    watcherPluginId: "acme.github", watcherMaterializationId: "materialization-1",
                } },
            } });
        }
        emitUpdate.mockClear();
        const rawBody = Uint8Array.from(Buffer.from('{"action":"opened"}', "utf8"));
        const signature = `sha256=${createHmac("sha256", "ingress-secret").update(rawBody).digest("hex")}`;
        const dependencies: PluginWebhookIngestDependenciesV1 = {
            findRoute: vi.fn(async () => ({
                routeId: "route-delivery",
                verifierKind: "github_hmac_sha256_v1" as const,
                routingKind: "accountEndpoint" as const,
                policyVersion: 1 as const,
            })),
            readCredentials: vi.fn(async () => [{ credentialVersionId: "credential-1", secret: "ingress-secret" }]),
            parseInstallationId: vi.fn(() => null),
            resolveEndpoint: vi.fn(async () => ({
                endpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
                revision: 1,
                accountId: "account-delivery",
                pluginId: "acme.github",
                webhookContributionId: "github-events",
                handlerActionId: "handle-webhook",
                sourceInstanceId: "source-1",
                routingKind: "accountEndpoint" as const,
                providerInstallationId: null,
                targetMaterialization: {
                    machineId: "machine-1",
                    materializationId: "materialization-1",
                    pluginId: "acme.github",
                },
                targetMachineInstallationId: "installation-1",
                targetPluginVersion: "1.0.0",
            })),
            readSealRecipient: async (accountId) => await inReadSnapshot(tx => readAccountSealRecipientInTx(tx, accountId)),
            admitDelivery: admitPluginWebhookDeliveryV1,
        };

        const send = (delivery: string, hookId: string, deliverySignature = signature) => ingestPluginWebhookV1({
            opaqueRouteId: "opaque-delivery",
            rawBody,
            headers: {
                "x-hub-signature-256": deliverySignature,
                "x-github-delivery": delivery,
                "x-github-hook-id": hookId,
                "x-github-event": "issues",
                "content-type": "application/json",
            },
            now: NOW,
            onCommittedWake: emitPluginWebhookDeliveryCommittedWakeV1,
            dependencies,
        });
        const readTrigger = () => db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        if (managed) {
            await send("invalid-signature", "42", `sha256=${"0".repeat(64)}`);
            expect(await readTrigger()).toMatchObject({ observationTransport: "checkpointedPull", watcherMachineId: "machine-1" });
            await send("wrong-hook", "99");
            expect(await readTrigger()).toMatchObject({ observationTransport: "checkpointedPull", watcherMachineId: "machine-1" });
            expect(await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpoint.id } }))
                .toMatchObject({ providerConfirmedAt: null });
        }
        const accepted = await send("delivery-guid-ingress-wake-1", "42");
        expect(accepted).toMatchObject({ kind: "accepted", duplicate: false });
        if (managed) {
            expect(await readTrigger()).toMatchObject({ observationTransport: "durablePush", watcherMachineId: null,
                watcherMachineInstallationId: null, watcherMaterializationId: null, watcherPluginId: null });
        }
        if (accepted.kind !== "accepted") throw new Error("Signed webhook delivery was not admitted");
        const row = await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: accepted.deliveryId } });
        const change = await readWebhookChange();
        expect(row).toMatchObject({
            accountId: "account-delivery",
            targetMachineId: "machine-1",
            targetMaterializationId: "materialization-1",
            state: "queued",
        });
        expect(emitUpdate).toHaveBeenCalledWith({
            userId: "account-delivery",
            payload: expect.objectContaining({
                seq: change.cursor,
                body: { t: "account-change" },
            }),
            recipientFilter: { type: "machine-only", machineId: "machine-1" },
        });
        expect(emitUpdate.mock.calls.filter(([event]) => (
            (event as Readonly<{ recipientFilter?: Readonly<{ type?: string; machineId?: string }> }>).recipientFilter?.type
            === "machine-only"
            && (event as Readonly<{ recipientFilter?: Readonly<{ type?: string; machineId?: string }> }>).recipientFilter?.machineId
            === "machine-1"
        ))).toHaveLength(1);
    });

    it("keeps the monthly ingress debit after duplicate delivery and retention compaction", async () => {
        const { account } = await seedCurrentTarget();
        Object.assign(process.env, { HAPPIER_INGRESS__EVENTS_PER_MONTH_MAX: "1" });
        const first = await admitPluginWebhookDeliveryV1(admissionParams());
        if (first.kind !== "admitted") throw new Error(`Expected admitted delivery, got ${first.kind}`);
        const usage = () => db.hostedUsageBucket.findUnique({
            where: { ownerKind_ownerId_period_metric: {
                ownerKind: "account", ownerId: account.id, period: "2026-08", metric: "hosted_ingress_events",
            } },
            select: { reserved: true, settled: true },
        });
        expect(await usage()).toEqual({ reserved: 0, settled: 1 });
        await expect(admitPluginWebhookDeliveryV1(admissionParams())).resolves.toMatchObject({ kind: "duplicate" });
        await expect(discardPluginWebhookDeliveryV1({ accountId: account.id, deliveryId: first.deliveryId,
            expectedRevision: 0, discardedByUserId: account.id, reasonCode: "user_discarded", now: NOW }))
            .resolves.toMatchObject({ kind: "discarded" });
        await db.pluginWebhookDelivery.update({ where: { id: first.deliveryId }, data: { metadataDeleteAt: NOW } });
        await expect(purgeExpiredPluginWebhookDeliveriesV1({ now: NOW })).resolves.toMatchObject({ metadataDeleted: 1 });
        await expect(admitPluginWebhookDeliveryV1({ ...admissionParams(), deliveryIdentityDigest: "b".repeat(64) }))
            .resolves.toEqual({ kind: "quotaExceeded" });
        expect(await usage()).toEqual({ reserved: 0, settled: 1 });
    });

    it("reobserves a duplicate without mutating payload, target, attempts, or wake state", async () => {
        await seedCurrentTarget();
        const wake = vi.fn();
        const first = await admitPluginWebhookDeliveryV1({ ...admissionParams(), onCommittedWake: wake });
        const before = await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { deliveryIdentityDigest: "a".repeat(64) } });
        const admittedChange = await readWebhookChange();

        // The ingress transaction rechecks the endpoint binding revision before
        // it resolves the unique dedupe conflict, and ingest always presents the
        // revision it just read, so a duplicate arrives at the current revision.
        await expect(admitPluginWebhookDeliveryV1({ ...admissionParams(), onCommittedWake: wake }))
            .resolves.toEqual({ kind: "duplicate", deliveryId: before.id });
        const after = await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: before.id } });
        expect(after).toEqual(before);
        expect(first.kind).toBe("admitted");
        expect(wake).toHaveBeenCalledTimes(1);
        await expect(readWebhookChange()).resolves.toEqual(admittedChange);
    });

    it("rolls back a deadline-expired admission held behind the Account transaction fence without a delivery, dedupe, change, or wake", async () => {
        // Prime the persisted identity before holding SQLite's writer so the
        // admission reaches its own fenced transaction rather than an identity
        // initialization write.
        harness?.resetEnv({ HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID });
        await db.simpleCache.upsert({
            where: { key: "server.identity.v1" },
            create: { key: "server.identity.v1", value: SERVER_IDENTITY_ID },
            update: { value: SERVER_IDENTITY_ID },
        });
        harness?.resetEnv({ HAPPIER_SERVER_IDENTITY_ID: undefined });
        await seedCurrentTarget();

        let releaseFence!: () => void;
        const fenceReleased = new Promise<void>((resolve) => { releaseFence = resolve; });
        let markFenceEntered!: () => void;
        const fenceEntered = new Promise<void>((resolve) => { markFenceEntered = resolve; });
        const holder = inTx(async (tx) => {
            await acquireAccountEncryptionTransitionFenceInTx(tx, "account-delivery", "exclusive");
            markFenceEntered();
            await fenceReleased;
        });
        await fenceEntered;

        const wake = vi.fn();
        const deadlineAdmission = {
            ...admissionParams(),
            deadlineAtMs: Date.now() + 1_200,
            onCommittedWake: wake,
        };
        const admission = admitPluginWebhookDeliveryV1(deadlineAdmission);
        const releaseTimer = setTimeout(releaseFence, 1_500);
        try {
            await expect(admission).rejects.toMatchObject({
                name: "TransactionDeadlineExceededError",
            });
        } finally {
            clearTimeout(releaseTimer);
            releaseFence();
            await holder;
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
        await expect(db.pluginWebhookDelivery.count()).resolves.toBe(0);
        await expect(db.pluginWebhookDelivery.count({
            where: { deliveryIdentityDigest: "a".repeat(64) },
        })).resolves.toBe(0);
        await expect(db.accountChange.count()).resolves.toBe(0);
        expect(wake).not.toHaveBeenCalled();
    }, 30_000);

    it("moves queued delivery ownership under the retargeted endpoint and marks the owning webhook domain", async () => {
        await seedCurrentTarget();
        await expect(admitPluginWebhookDeliveryV1(admissionParams())).resolves.toMatchObject({ kind: "admitted" });
        const beforeMove = await readWebhookChange();
        await db.machine.create({
            data: {
                id: "machine-2",
                accountId: "account-delivery",
                metadata: "{}",
                installationId: "installation-2",
                pluginMaterializationRevision: 1n,
                operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: "account-delivery",
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: "machine-2",
                materializationId: "materialization-2",
                pluginId: "acme.github",
                version: "1.0.0",
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: RELEASE_FACTS.archiveDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: NOW,
            },
        });
        await db.pluginWebhookEndpoint.update({
            where: { id: "wh_ep_AAECAwQFBgcICQoLDA0ODw" },
            data: {
                previousTargetMachineId: "machine-1",
                previousTargetMachineInstallationId: "installation-1",
                previousTargetMaterializationId: "materialization-1",
                previousTargetPluginVersion: "1.0.0",
                targetMachineId: "machine-2",
                targetMachineInstallationId: "installation-2",
                targetMaterializationId: "materialization-2",
                targetPluginVersion: "1.0.0",
                revision: 2,
            },
        });

        await expect(movePendingPluginWebhookDeliveriesV1({
            accountId: "account-delivery",
            webhookEndpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
            endpointRevision: 2,
            targetMaterialization: {
                machineId: "machine-2",
                materializationId: "materialization-2",
                pluginId: "acme.github",
            },
        })).resolves.toEqual({ moved: 1, skippedClaimed: 0, nextCursor: null, done: true });
        await expect(db.pluginWebhookDelivery.findUniqueOrThrow({ where: { deliveryIdentityDigest: "a".repeat(64) } }))
            .resolves.toMatchObject({ targetMachineId: "machine-2", targetMaterializationId: "materialization-2" });
        await expect(readWebhookChange()).resolves.toMatchObject({
            cursor: expect.any(Number),
            hint: { pluginDomain: "webhook", pluginId: "acme.github" },
        });
        expect((await readWebhookChange()).cursor).toBeGreaterThan(beforeMove.cursor);
    });

    it("moves every stale frozen target after the endpoint moved twice, not only the immediately prior one", async () => {
        // A -> B -> C. The row admitted while the endpoint pointed at A is as
        // stranded as the one admitted at B: neither will ever be claimed,
        // because claim only grants work frozen to a currently claimable
        // target. Selecting by the endpoint's *immediately prior* target would
        // silently leave the A row behind with no second operation able to
        // reach it.
        await seedCurrentTarget();
        await expect(admitPluginWebhookDeliveryV1(admissionParams())).resolves.toMatchObject({ kind: "admitted" });
        await seedAdditionalTarget("machine-2", "installation-2", "materialization-2");
        await moveEndpointTarget({
            revision: 2,
            previous: { machineId: "machine-1", machineInstallationId: "installation-1", materializationId: "materialization-1" },
            next: { machineId: "machine-2", machineInstallationId: "installation-2", materializationId: "materialization-2" },
        });
        await expect(admitPluginWebhookDeliveryV1({
            ...admissionParams(2),
            deliveryIdentityDigest: "b".repeat(64),
        })).resolves.toMatchObject({ kind: "admitted" });
        await seedAdditionalTarget("machine-3", "installation-3", "materialization-3");
        await moveEndpointTarget({
            revision: 3,
            previous: { machineId: "machine-2", machineInstallationId: "installation-2", materializationId: "materialization-2" },
            next: { machineId: "machine-3", machineInstallationId: "installation-3", materializationId: "materialization-3" },
        });

        await expect(movePendingPluginWebhookDeliveriesV1({
            accountId: "account-delivery",
            webhookEndpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
            endpointRevision: 3,
            targetMaterialization: {
                machineId: "machine-3",
                materializationId: "materialization-3",
                pluginId: "acme.github",
            },
        })).resolves.toEqual({ moved: 2, skippedClaimed: 0, nextCursor: null, done: true });
        await expect(db.pluginWebhookDelivery.count({
            where: {
                targetMachineId: "machine-3",
                targetMachineInstallationId: "installation-3",
                targetMaterializationId: "materialization-3",
                targetPluginVersion: "1.0.0",
            },
        })).resolves.toBe(2);
    });

    it("fails closed when endpoint revision, Account mode, or exact target currentness changed", async () => {
        await seedCurrentTarget();
        await expect(admitPluginWebhookDeliveryV1(admissionParams(2))).resolves.toEqual({ kind: "endpointUnavailable" });
        const staleStored = admissionParams().stored;
        await expect(admitPluginWebhookDeliveryV1({
            ...admissionParams(),
            stored: {
                ...staleStored,
                encryption: { mode: "e2ee", contentKeyFingerprint: "sha256:stale" },
            },
        })).resolves.toEqual({ kind: "accountEncryptionChanged" });
        await db.machine.update({ where: { id: "machine-1" }, data: { installationId: "installation-2" } });
        await expect(admitPluginWebhookDeliveryV1(admissionParams())).resolves.toEqual({ kind: "targetUnavailable" });
        await expect(db.pluginWebhookDelivery.count()).resolves.toBe(0);
    });
});

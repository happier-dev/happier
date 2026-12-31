import {
    EMAIL_CHANNEL_ACTION_IDS,
    EMAIL_RESEND_WEBHOOK_ID,
} from "../../../../../../packages/plugins/channel-email/src/constants";
import { type PluginWebhookVerifierV1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { normalizePluginReleaseFactsV1 } from "@happier-dev/protocol";
import { db } from "@/storage/db";

const NOW = new Date("2026-08-10T00:00:00.000Z");
export const SERVER_IDENTITY_ID = "srv_webhookDeliveryStore1";

export const RELEASE_FACTS = normalizePluginReleaseFactsV1({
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

export async function seedCurrentTarget(
    verifierKind: PluginWebhookVerifierV1['kind'] = "github_hmac_sha256_v1",
    email = false,
    home?: { accountId: string; serverIdentityId: string },
) {
    const pluginId = email ? "happier.channel.email" : "acme.github";
    const contributionId = email ? EMAIL_RESEND_WEBHOOK_ID : "github-events";
    const handlerActionId = email ? EMAIL_CHANNEL_ACTION_IDS.resendWebhook : "handle-webhook";
    const account = home
        ? await db.account.findUniqueOrThrow({ where: { id: home.accountId } })
        : await db.account.create({ data: { id: "account-delivery", publicKey: null, encryptionMode: "plain" } });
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
            serverIdentityId: home?.serverIdentityId ?? SERVER_IDENTITY_ID,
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

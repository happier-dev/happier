import { readPrivateDeploymentBrokerOrigin } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { projectBrokerWebhookVerifier } from "./privateWebhookCredential";
import { StoredSharedGitHubWebhookBindingV1Schema } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { randomBytes as nodeRandomBytes, randomUUID } from "node:crypto";

import { PluginWebhookEndpointEnsureResultV1Schema, PluginWebhookEndpointIdV1Schema, PluginWebhookEndpointReadResultV1Schema, PluginWebhookEndpointRetargetResultV1Schema, PluginWebhookEndpointRevokeResultV1Schema, PluginWebhookPublicUrlV1Schema, PluginWebhookRoutingPolicyV1Schema, formatPluginWebhookEndpointIdV1, type PluginWebhookEndpointEnsureInputV1, type PluginWebhookEndpointEnsureResultV1, type PluginWebhookEndpointReadResultV1, type PluginWebhookEndpointRetargetResultV1, type PluginWebhookEndpointRevokeResultV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import type { AutomationPluginEventObservationTransportInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1, SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1, SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { createPluginWebhookCheckIdDigestV1, createPluginWebhookIdentityFingerprintV1 as fingerprint } from './checkIdDigest';
export { createPluginWebhookCheckIdDigestV1 } from './checkIdDigest';

import { db, isPrismaErrorCode } from "@/storage/db";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { buildPublicHomeUrl } from "@/app/serverUrls/effectiveServerUrls";
import type { validateHostedTelegramStatusNoticeBinding } from "@/app/workers/hostedWorkerExecution";
import { TELEGRAM_CHANNEL_PLUGIN_ID, TELEGRAM_UPDATES_WEBHOOK_ID, TELEGRAM_UPDATES_WEBHOOK_VERIFIER } from "@happier-dev/plugins-channel-telegram/hosted";

import { encryptPluginWebhookCredentialSecretV1 } from "./credentialCipher";
import { createGeneratedPluginWebhookCredentialMaterialV1 } from "./credentialMaterial";
import { createInitialPluginWebhookCredentialTxV1 } from "./credentialStore";
import { hasHomeHeartbeatCheckInTx } from "./homeHeartbeatEndpoint";
import { readPublicWebhookRoutingPolicyV1 } from "./sep3415SubscriptionMetadata";
import { HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND, isContributionSetupCompatibleWithRoutingKindV1, isPluginWebhookRoutingPolicyCompatibleV1, readPluginWebhookEndpointRoutingPolicyV1, readProviderInstallationSetupV1 } from "./routingKind";
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, readPluginWebhookSenderPolicyKindV1 } from "@happier-dev/protocol/plugins/contributions/webhooks";
import { projectPluginWebhookEndpointReadinessV1 } from "./endpointReadiness";
import { isSep3415WebhookContributionV1 } from "./sep3415SubscriptionMetadata";
import { markPluginWebhookAccountChangedInTxV1 } from "./accountChange";
import { activePluginWebhookEndpointWithRouteWhereV1 } from './routeStore';
import { publishHomeDiscordBindingChangeAfterCommit } from "./homeDiscordBindingChange";
import { isPluginWebhookSignedVerifierKindV1, usesProviderWebhookSigningSecretV1 } from "./verifiers/catalog";
import { DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1, type PluginWebhookVerifierV1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

const MANAGED_GITHUB_ENDPOINT_KEY_PREFIX = 'managed-github-repository:';
const MANAGED_SEP3415_ENDPOINT_KEY_PREFIX = 'sep3415:';

export function managedGithubEndpointKey(repositoryId: string): string {
    return MANAGED_GITHUB_ENDPOINT_KEY_PREFIX + repositoryId;
}

export function isManagedGithubEndpointKey(key: string | null): boolean {
    return key?.startsWith(MANAGED_GITHUB_ENDPOINT_KEY_PREFIX) ?? false;
}

export function managedSep3415EndpointKey(triggerId: string, triggerRevision: number): string {
    return `${MANAGED_SEP3415_ENDPOINT_KEY_PREFIX}${triggerId}:${triggerRevision}`;
}

export function isManagedSep3415EndpointKey(key: string | null): boolean {
    return key?.startsWith(MANAGED_SEP3415_ENDPOINT_KEY_PREFIX) ?? false;
}

export function fingerprintManagedSep3415WebhookWatcher(
    transport: Exclude<AutomationPluginEventObservationTransportInput, { kind: 'durablePush' }>,
    encryptedSourceInstanceId?: string,
): string {
    return fingerprint(encryptedSourceInstanceId === undefined ? transport : { transport, encryptedSourceInstanceId });
}

const MANAGED_SEP3415_OPAQUE_ROUTE_PREFIX = "opaque_sep3415_";

export function isManagedSep3415OpaqueRoute(opaqueRouteId: string | undefined): boolean {
    return opaqueRouteId?.startsWith(MANAGED_SEP3415_OPAQUE_ROUTE_PREFIX) ?? false;
}

/** Owns the verification-only endpoint enrolled by the Automation transaction. */
export async function stageManagedSep3415WebhookEndpointTx(tx: Tx, params: Readonly<{
    accountId: string;
    triggerId: string;
    triggerRevision: number;
    sourceInstanceId: string;
    saveFingerprint?: string;
    privateVerifier?: boolean;
    target?: Readonly<{ machineId: string; installationId: string; materializationId: string; pluginVersion?: string }>;
}>) {
    const opaqueRouteId = `${MANAGED_SEP3415_OPAQUE_ROUTE_PREFIX}${randomUUID()}`;
    const endpointId = formatPluginWebhookEndpointIdV1(nodeRandomBytes(16));
    const route = await tx.pluginWebhookRoute.create({
        data: { opaqueRouteId, routingKind: "accountEndpoint", verifierKind: "standard_webhooks_v1", policyVersion: 1 },
        select: { id: true },
    });
    await tx.pluginWebhookEndpoint.create({
        data: {
            id: endpointId, accountId: params.accountId, pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
            webhookContributionId: SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1,
            handlerActionId: SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1,
            sourceInstanceId: params.sourceInstanceId,
            checkIdDigest: `${params.triggerId}:${params.triggerRevision}`,
            ensureIdempotencyKey: managedSep3415EndpointKey(params.triggerId, params.triggerRevision),
            ensureRequestFingerprint: params.saveFingerprint,
            setupKind: "accountEndpointV1", routeId: route.id, routingKind: "accountEndpoint",
            ...(params.target ? {
                targetMachineId: params.target.machineId,
                targetMachineInstallationId: params.target.installationId,
                targetMaterializationId: params.target.materializationId,
                targetPluginVersion: params.target.pluginVersion,
            } : {}),
        },
        select: { id: true },
    });
    await tx.pluginWebhookRoute.update({ where: { id: route.id }, data: { accountEndpointId: endpointId }, select: { id: true } });
    if (params.privateVerifier) return { endpointId, routeId: route.id, opaqueRouteId };
    const credential = createGeneratedPluginWebhookCredentialMaterialV1({ verifierKind: "standard_webhooks_v1" });
    await createInitialPluginWebhookCredentialTxV1(tx, { routeId: route.id, ...credential });
    return { endpointId, routeId: route.id, opaqueRouteId, signingSecret: credential.secret };
}

export async function readManagedSep3415WebhookSaveFingerprintsTx(
    tx: Tx, accountId: string, endpointIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
    const fingerprints = new Map<string, string>();
    for (const ids of portableQueryChunks({ values: endpointIds, bindingsPerValue: 1, fixedBindings: 6 })) {
        const endpoints = await tx.pluginWebhookEndpoint.findMany({
            where: {
                id: { in: [...ids] }, accountId, pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
                enabled: true, revokedAt: null, releasedAt: null,
                ensureIdempotencyKey: { startsWith: MANAGED_SEP3415_ENDPOINT_KEY_PREFIX },
            },
            select: { id: true, ensureRequestFingerprint: true },
        });
        for (const endpoint of endpoints) {
            if (endpoint.ensureRequestFingerprint !== null) fingerprints.set(endpoint.id, endpoint.ensureRequestFingerprint);
        }
    }
    return fingerprints;
}

type TelegramStatusNoticeBindingError = Extract<Awaited<ReturnType<typeof validateHostedTelegramStatusNoticeBinding>>, { ok: false }>["error"];

export class PluginWebhookEndpointStoreError extends Error {
    constructor(readonly code:
        | "idempotency_conflict"
        | "invalid_routing_policy"
        | "endpoint_unavailable"
        | "route_unavailable"
        | "source_conflict"
        | "installation_conflict"
        | TelegramStatusNoticeBindingError
    ) {
        super(code);
        this.name = "PluginWebhookEndpointStoreError";
    }
}

export type ResolvedPluginWebhookContributionV1 = Readonly<{
    pluginId: string;
    localId: string;
    routingKind: "accountEndpoint" | "providerInstallation";
    handlerActionLocalId: string;
    verifierKind: PluginWebhookVerifierV1['kind'];
}> | Readonly<{
    pluginId: string;
    localId: string;
    routingKind: "accountEndpoint";
    handlerActionLocalId: null;
    verifierKind: "capabilityUrl_v1";
}>;

export type ResolvedPluginWebhookTargetV1 = Readonly<{
    materialization: Readonly<{ machineId: string; materializationId: string; pluginId: string }>;
    machineInstallationId: string;
    pluginVersion: string;
}>;

type Awaitable<T> = T | Promise<T>;

type AuthorizeSharedInstallationV1 = (params: Readonly<{
    tx: Tx;
    accountId: string;
    routeId: string;
    installationId: string;
    installationAuthorizationRef: string;
}>) => Awaitable<Readonly<{ installerUserId?: string }> | null>;

export type PluginWebhookEndpointStoreV1 = Readonly<{
    ensure(input: PluginWebhookEndpointEnsureInputV1 & Readonly<{ accountId: string }>): Promise<PluginWebhookEndpointEnsureResultV1>;
    read(input: Readonly<{ accountId: string; webhookEndpointId: string; includeBrokerVerifier?: true }>): Promise<PluginWebhookEndpointReadResultV1>;
    revoke(input: Readonly<{
        accountId: string;
        webhookEndpointId: string;
        expectedRevision: number;
        idempotencyKey: string;
    }>): Promise<PluginWebhookEndpointRevokeResultV1>;
    retarget(input: Readonly<{
        accountId: string;
        webhookEndpointId: string;
        expectedRevision: number;
        targetMaterialization: ResolvedPluginWebhookTargetV1["materialization"];
        idempotencyKey: string;
    }>): Promise<PluginWebhookEndpointRetargetResultV1>;
}>;

export function formatPluginWebhookEndpointPublicUrlV1(publicBaseUrl: string, opaqueRouteId: string): string {
    return PluginWebhookPublicUrlV1Schema.parse(buildPublicHomeUrl(publicBaseUrl, `/v1/plugins/webhooks/${opaqueRouteId}`).href);
}

/** An endpoint whose installation ended gives up the place, the connection and the request that made it. */
const releasedPluginWebhookInstallationV1 = (now: Date) => ({
    providerInstallationId: null,
    sourceInstanceId: null,
    ensureIdempotencyKey: null,
    ensureRequestFingerprint: null,
    enabled: false,
    releasedAt: now,
    revision: { increment: 1 },
});

export async function releaseVerifiedPluginWebhookInstallationV1(params: Readonly<{
    routeId: string;
    providerInstallationId: string;
    now: Date;
    occurredAt?: Date;
}>): Promise<void> {
    await inTx(async (tx) => {
        const binding = await tx.pluginWebhookEndpoint.findUnique({
            where: { routeId_providerInstallationId: {
                routeId: params.routeId,
                providerInstallationId: params.providerInstallationId,
            } },
            select: { id: true, accountId: true, pluginId: true, createdAt: true },
        });
        // Slack reports uninstall time in whole seconds.
        if (!binding || (params.occurredAt
            && Math.floor(binding.createdAt.getTime() / 1000) > params.occurredAt.getTime() / 1000)) return;
        if (binding.accountId === null) {
            // Account deletion already removed the deliveries of this tombstone.
            await tx.pluginWebhookEndpoint.delete({ where: { id: binding.id } });
            return;
        }
        await tx.pluginWebhookEndpoint.update({
            where: { id: binding.id },
            data: releasedPluginWebhookInstallationV1(params.now),
        });
        if (binding.pluginId !== null) {
            await markPluginWebhookAccountChangedInTxV1(tx, { accountId: binding.accountId, pluginId: binding.pluginId });
        }
    }, { isolationLevel: "Serializable" });
}

const ENSURE_REJOIN_SELECT_V1 = {
    id: true,
    pluginId: true,
    webhookContributionId: true,
    sourceInstanceId: true,
    revision: true,
    routingKind: true,
    enabled: true,
    revokedAt: true,
    providerConfirmedAt: true,
    handlerActionId: true,
    setupKind: true,
    ensureRequestFingerprint: true,
    route: { select: { opaqueRouteId: true, enabled: true, revokedAt: true, verifierKind: true } },
} as const;

function projectEnsureRejoin(row: Readonly<{
    id: string;
    revision: number;
    routingKind: string;
    enabled: boolean;
    revokedAt: Date | null;
    providerConfirmedAt: Date | null;
    handlerActionId: string | null;
    setupKind?: string | null;
    ensureRequestFingerprint: string | null;
    route: Readonly<{ opaqueRouteId: string; enabled: boolean; revokedAt: Date | null; verifierKind: string }>;
}>, requestFingerprint: string, publicBaseUrl: string): PluginWebhookEndpointEnsureResultV1 {
    if (row.ensureRequestFingerprint !== requestFingerprint) {
        throw new PluginWebhookEndpointStoreError("idempotency_conflict");
    }
    // This request resolved the exact current target before rejoining, and the
    // fingerprint proves the rejoined row froze that same materialization,
    // installation, and plugin version.
    return projectEnsuredEndpoint(row, publicBaseUrl);
}

function projectEnsuredEndpoint(
    row: Omit<Parameters<typeof projectEnsureRejoin>[0], "ensureRequestFingerprint">, publicBaseUrl: string,
): PluginWebhookEndpointEnsureResultV1 {
    return PluginWebhookEndpointEnsureResultV1Schema.parse({
        webhookEndpointId: row.id,
        revision: row.revision,
        publicUrl: formatPluginWebhookEndpointPublicUrlV1(publicBaseUrl, row.route.opaqueRouteId),
        readiness: projectPluginWebhookEndpointReadinessV1({
            endpointEnabled: row.enabled,
            endpointRevokedAt: row.revokedAt,
            routeEnabled: row.route.enabled,
            routeRevokedAt: row.route.revokedAt,
            targetStatus: "current",
            providerConfirmedAt: row.providerConfirmedAt,
            // A rejoin never repeats the creating response's one-time secret.
            oneTimeCredentialDisclosureLost: row.routingKind === "accountEndpoint" && row.setupKind !== "capabilityUrlV1"
                && !usesProviderWebhookSigningSecretV1(row.route.verifierKind),
            handlerActionId: row.handlerActionId,
        }),
    });
}

async function readEnsureIdempotencyV1(accountId: string, idempotencyKey: string, tx?: Tx) {
    return await (tx ?? db).pluginWebhookEndpoint.findFirst({
        where: { accountId, ensureIdempotencyKey: idempotencyKey },
        select: ENSURE_REJOIN_SELECT_V1,
    });
}

export async function findBoundProviderInstallationV1(
    client: Pick<Tx, "pluginWebhookEndpoint">,
    contribution: Pick<ResolvedPluginWebhookContributionV1, "pluginId" | "localId" | "verifierKind" | "routingKind">,
    providerInstallationId: string,
) {
    return await client.pluginWebhookEndpoint.findFirst({
        where: {
            providerInstallationId,
            route: {
                operatorPluginId: contribution.pluginId,
                operatorWebhookContributionId: contribution.localId,
                verifierKind: contribution.verifierKind,
                routingKind: contribution.routingKind,
            },
        },
        select: { ...ENSURE_REJOIN_SELECT_V1, accountId: true, targetMachineId: true, targetMaterializationId: true },
    });
}

/** This Account's own working connection of an installation; a revoked one needs a new approval. */
export async function findConnectedProviderInstallationV1(
    client: Parameters<typeof findBoundProviderInstallationV1>[0], contribution: Parameters<typeof findBoundProviderInstallationV1>[1],
    providerInstallationId: string, accountId: string,
) {
    const bound = await findBoundProviderInstallationV1(client, contribution, providerInstallationId);
    const { sourceInstanceId } = bound ?? {};
    return bound && sourceInstanceId && bound.accountId === accountId && bound.enabled && bound.revokedAt === null
        ? { ...bound, sourceInstanceId } : null;
}

/** A hosted Workflow attaches to the Account's existing Broker GitHub App endpoint. */
export async function readBrokerGithubPushWebhookEndpointInTx(tx: Tx, input: Readonly<{
    accountId: string;
    webhookEndpointId: string;
    sourceInstanceId: string;
}>) {
    const contribution = GITHUB_APP_WEBHOOK_CONTRIBUTION_V1;
    const active = activePluginWebhookEndpointWithRouteWhereV1;
    const endpoint = await tx.pluginWebhookEndpoint.findFirst({
        where: {
            ...active,
            id: input.webhookEndpointId,
            accountId: input.accountId,
            sourceInstanceId: input.sourceInstanceId,
            setupKind: 'githubSharedInstallationV1',
            providerInstallationId: { not: null },
            route: { ...active.route, operatorPluginId: contribution.pluginId,
                operatorWebhookContributionId: contribution.localId, routingKind: 'providerInstallation' },
        },
        select: { providerInstallationId: true, providerRepositoryHookId: true, brokerEventPermissions: true,
            route: { select: { id: true, verifierKind: true, privateBrokerCredential: true } } },
    });
    return endpoint && projectBrokerWebhookVerifier(endpoint.route, endpoint.providerRepositoryHookId,
        { installationId: endpoint.providerInstallationId, brokerEventPermissions: endpoint.brokerEventPermissions });
}

async function readEnsureDeterministicConflictV1(params: Readonly<{
    accountId: string;
    input: PluginWebhookEndpointEnsureInputV1;
    contribution: ResolvedPluginWebhookContributionV1;
    tx?: Tx;
}>): Promise<"source_conflict" | "installation_conflict" | null> {
    const client = params.tx ?? db;
    const source = await client.pluginWebhookEndpoint.findFirst({
        where: {
            accountId: params.accountId,
            pluginId: params.contribution.pluginId,
            webhookContributionId: params.contribution.localId,
            sourceInstanceId: params.input.sourceInstanceId,
            checkId: params.input.setup.kind === "capabilityUrlV1" ? params.input.setup.checkId : "",
            checkIdDigest: createPluginWebhookCheckIdDigestV1(params.input.setup.kind === "capabilityUrlV1" ? params.input.setup.checkId : ""),
        },
        select: { id: true },
    });
    if (source) return "source_conflict";

    const shared = readProviderInstallationSetupV1(params.input.setup);
    if (!shared) return null;
    const installation = await findBoundProviderInstallationV1(client, params.contribution, shared.installationId);
    return installation ? "installation_conflict" : null;
}

function ensureFingerprint(params: Readonly<{
    input: PluginWebhookEndpointEnsureInputV1;
    contribution: ResolvedPluginWebhookContributionV1;
    target: ResolvedPluginWebhookTargetV1;
}>): string {
    const routingPolicy = readPluginWebhookEndpointRoutingPolicyV1(params.input.setup);
    return fingerprint({
        webhookContribution: params.input.webhookContribution,
        targetMaterialization: params.input.targetMaterialization,
        sourceInstanceId: params.input.sourceInstanceId,
        setupKind: params.input.setup.kind,
        ...(params.input.setup.kind === "capabilityUrlV1" ? { checkId: params.input.setup.checkId } : {}),
        ...(params.input.setup.kind === "accountEndpointV1" && params.input.setup.telegramStatusNoticeBinding
            ? { telegramStatusNoticeBinding: params.input.setup.telegramStatusNoticeBinding } : {}),
        ...(routingPolicy ? { routingPolicy } : {}),
        providerInstallationId: readProviderInstallationSetupV1(params.input.setup)?.installationId ?? null,
        handlerActionLocalId: params.contribution.handlerActionLocalId,
        targetMachineInstallationId: params.target.machineInstallationId,
        targetPluginVersion: params.target.pluginVersion,
    });
}

function isTelegramStatusNoticeContribution(contribution: ResolvedPluginWebhookContributionV1): boolean {
    return contribution.pluginId === TELEGRAM_CHANNEL_PLUGIN_ID
        && contribution.localId === TELEGRAM_UPDATES_WEBHOOK_ID
        && contribution.routingKind === "accountEndpoint"
        && contribution.verifierKind === TELEGRAM_UPDATES_WEBHOOK_VERIFIER;
}

const telegramStatusNoticeBindingValidated = Symbol("telegramStatusNoticeBindingValidated");

export async function ensurePluginWebhookEndpointV1(params: Readonly<{
    tx?: Tx;
    accountId: string;
    input: PluginWebhookEndpointEnsureInputV1;
    contribution: ResolvedPluginWebhookContributionV1;
    target: ResolvedPluginWebhookTargetV1;
    publicBaseUrl: string;
    randomBytes?: (length: number) => Uint8Array;
    managed?: true;
    authorizeSharedInstallation?: AuthorizeSharedInstallationV1;
    [telegramStatusNoticeBindingValidated]?: true;
}>): Promise<PluginWebhookEndpointEnsureResultV1> {
    const shared = readProviderInstallationSetupV1(params.input.setup);
    const routingPolicy = readPluginWebhookEndpointRoutingPolicyV1(params.input.setup);
    if (shared && !params.authorizeSharedInstallation) {
        throw new PluginWebhookEndpointStoreError("installation_conflict");
    }
    if (
        isManagedGithubEndpointKey(params.input.idempotencyKey) !== (params.managed === true)
        || isManagedSep3415EndpointKey(params.input.idempotencyKey)
        || params.input.webhookContribution.pluginId !== params.contribution.pluginId
        || params.input.webhookContribution.localId !== params.contribution.localId
        || params.input.targetMaterialization.machineId !== params.target.materialization.machineId
        || params.input.targetMaterialization.materializationId !== params.target.materialization.materializationId
        || params.input.targetMaterialization.pluginId !== params.target.materialization.pluginId
        || params.target.materialization.pluginId !== params.contribution.pluginId
        || (params.input.setup.kind === "capabilityUrlV1") !== (params.contribution.verifierKind === "capabilityUrl_v1")
        || !isPluginWebhookRoutingPolicyCompatibleV1({
            verifierKind: params.contribution.verifierKind,
            routingPolicy,
        })
        || !isContributionSetupCompatibleWithRoutingKindV1({
            contributionRoutingKind: params.contribution.routingKind,
            verifierKind: params.contribution.verifierKind,
            setupKind: params.input.setup.kind,
        })
    ) {
        throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
    }
    if (params.input.setup.kind === "capabilityUrlV1") {
        const existingHeartbeat = await (params.tx ?? db).pluginWebhookEndpoint.findFirst({
            where: { accountId: params.accountId, pluginId: params.contribution.pluginId,
                webhookContributionId: params.contribution.localId, sourceInstanceId: params.input.sourceInstanceId,
                checkId: params.input.setup.checkId, checkIdDigest: createPluginWebhookCheckIdDigestV1(params.input.setup.checkId),
                setupKind: "capabilityUrlV1" },
            select: { id: true, revision: true, enabled: true, revokedAt: true, releasedAt: true,
                providerConfirmedAt: true, handlerActionId: true,
                targetMachineId: true, targetMachineInstallationId: true, targetMaterializationId: true, targetPluginVersion: true,
                route: { select: { opaqueRouteId: true, enabled: true, revokedAt: true, verifierKind: true } } },
        });
        if (existingHeartbeat) {
            if (!existingHeartbeat.enabled || existingHeartbeat.revokedAt !== null || existingHeartbeat.releasedAt !== null
                || !existingHeartbeat.route.enabled || existingHeartbeat.route.revokedAt !== null
                || existingHeartbeat.route.verifierKind !== "capabilityUrl_v1") {
                throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
            }
            const sameTarget = existingHeartbeat.targetMachineId === params.target.materialization.machineId
                && existingHeartbeat.targetMaterializationId === params.target.materialization.materializationId
                && existingHeartbeat.targetMachineInstallationId === params.target.machineInstallationId
                && existingHeartbeat.targetPluginVersion === params.target.pluginVersion;
            const moved = sameTarget ? null : await retargetPluginWebhookEndpointV1({
                ...(params.tx ? { tx: params.tx } : {}), accountId: params.accountId,
                webhookEndpointId: existingHeartbeat.id, expectedRevision: existingHeartbeat.revision,
                idempotencyKey: params.input.idempotencyKey, target: params.target,
            });
            if (moved && moved.kind !== "retargeted" && moved.kind !== "alreadyRetargeted") {
                throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
            }
            return { webhookEndpointId: existingHeartbeat.id, revision: moved?.revision ?? existingHeartbeat.revision,
                publicUrl: formatPluginWebhookEndpointPublicUrlV1(params.publicBaseUrl, existingHeartbeat.route.opaqueRouteId),
                readiness: projectPluginWebhookEndpointReadinessV1({ endpointEnabled: existingHeartbeat.enabled,
                    endpointRevokedAt: existingHeartbeat.revokedAt, routeEnabled: existingHeartbeat.route.enabled,
                    routeRevokedAt: existingHeartbeat.route.revokedAt, targetStatus: "current", providerConfirmedAt: existingHeartbeat.providerConfirmedAt,
                    oneTimeCredentialDisclosureLost: false, handlerActionId: existingHeartbeat.handlerActionId }) };
        }
    }
    const requestFingerprint = ensureFingerprint(params);
    const isSep3415 = isSep3415WebhookContributionV1(params.contribution.pluginId, params.contribution.localId);
    const isRetiredSep3415Rejoin = (endpoint: NonNullable<Awaited<ReturnType<typeof readEnsureIdempotencyV1>>>) =>
        isSep3415 && endpoint.revokedAt !== null
        && endpoint.pluginId === params.contribution.pluginId
        && endpoint.webhookContributionId === params.contribution.localId
        && endpoint.sourceInstanceId === params.input.sourceInstanceId;
    const existing = await readEnsureIdempotencyV1(params.accountId, params.input.idempotencyKey, params.tx);
    if (existing && !isRetiredSep3415Rejoin(existing)) {
        return projectEnsureRejoin(existing, requestFingerprint, params.publicBaseUrl);
    }
    const binding = params.input.setup.kind === "accountEndpointV1" ? params.input.setup.telegramStatusNoticeBinding : undefined;
    if (binding && (!params[telegramStatusNoticeBindingValidated] || !isTelegramStatusNoticeContribution(params.contribution))) {
        throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
    }
    const persist = async (tx: Tx): Promise<PluginWebhookEndpointEnsureResultV1> => {
            const raced = params.tx ? null : await tx.pluginWebhookEndpoint.findFirst({
                where: { accountId: params.accountId, ensureIdempotencyKey: params.input.idempotencyKey },
                select: ENSURE_REJOIN_SELECT_V1,
            });
            if (raced && !isRetiredSep3415Rejoin(raced)) {
                return projectEnsureRejoin(raced, requestFingerprint, params.publicBaseUrl);
            }
            if (isSep3415) {
                // A retired route keeps its history but does not occupy this source's
                // setup slot. Allocate a distinct callback and credential below.
                await tx.pluginWebhookEndpoint.updateMany({
                    where: {
                        accountId: params.accountId, pluginId: params.contribution.pluginId,
                        webhookContributionId: params.contribution.localId, sourceInstanceId: params.input.sourceInstanceId,
                        checkIdDigest: createPluginWebhookCheckIdDigestV1(""), enabled: false, revokedAt: { not: null },
                    },
                    data: { releasedAt: new Date(), sourceInstanceId: null, ensureIdempotencyKey: null, ensureRequestFingerprint: null },
                });
            }

            const isDiscordGateway = params.contribution.verifierKind === DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1;
            const isSharedGitHub = params.input.setup.kind === 'githubSharedInstallationV1';
            const sharedRoute = shared ? await tx.pluginWebhookRoute.findFirst({
                where: {
                    operatorPluginId: params.contribution.pluginId,
                    operatorWebhookContributionId: params.contribution.localId,
                    verifierKind: params.contribution.verifierKind,
                    routingKind: params.contribution.routingKind,
                    enabled: true,
                    revokedAt: null,
                    ...(isSharedGitHub ? {} : { currentCredentialId: isDiscordGateway ? null : { not: null } }),
                },
                select: { id: true, opaqueRouteId: true, enabled: true, revokedAt: true,
                    currentCredentialId: true, privateBrokerCredential: true },
            }) : null;
            const hasSharedVerifier = sharedRoute && (!isSharedGitHub || sharedRoute.currentCredentialId !== null
                || StoredSharedGitHubWebhookBindingV1Schema.safeParse(sharedRoute.privateBrokerCredential).success);
            const installation = shared && sharedRoute && hasSharedVerifier ? await params.authorizeSharedInstallation?.({
                tx,
                accountId: params.accountId,
                routeId: sharedRoute.id,
                installationId: shared.installationId,
                installationAuthorizationRef: shared.authorizationRef,
            }) : null;
            if (shared && !installation) throw new PluginWebhookEndpointStoreError("installation_conflict");
            // A GitHub installation covers many repositories: another approval of
            // it joins the connection that this Account's triggers already use.
            if (shared && params.input.setup.kind === "githubSharedInstallationV1") {
                const connected = await findConnectedProviderInstallationV1(tx, params.contribution, shared.installationId, params.accountId);
                if (connected?.sourceInstanceId === params.input.sourceInstanceId) return projectEnsuredEndpoint(connected, params.publicBaseUrl);
            }
            const effectiveRoutingPolicy = routingPolicy ?? (installation?.installerUserId
                ? PluginWebhookRoutingPolicyV1Schema.safeParse({
                    kind: readPluginWebhookSenderPolicyKindV1(params.contribution.verifierKind),
                    allowedSenderIds: [installation.installerUserId],
                }).data
                : undefined);
            // The proved approval replaces the one this connection was using, and
            // the one this Account left halfway for the same workspace or place.
            // A GitHub installation covers many repositories, so its first
            // connection keeps it.
            if (shared) await tx.pluginWebhookEndpoint.updateMany({
                where: { accountId: params.accountId, pluginId: params.contribution.pluginId,
                    webhookContributionId: params.contribution.localId,
                    OR: [{ sourceInstanceId: params.input.sourceInstanceId },
                        ...(params.input.setup.kind === "githubSharedInstallationV1" ? []
                            : [{ providerInstallationId: shared.installationId }])] },
                data: releasedPluginWebhookInstallationV1(new Date()),
            });
            const conflict = await readEnsureDeterministicConflictV1({ ...params, tx });
            if (conflict) throw new PluginWebhookEndpointStoreError(conflict);

            const randomBytes = params.randomBytes ?? nodeRandomBytes;
            const endpointId = PluginWebhookEndpointIdV1Schema.parse(formatPluginWebhookEndpointIdV1(randomBytes(16)));
            const opaqueRouteId = params.contribution.routingKind === "accountEndpoint"
                ? `wh_route_${Buffer.from(randomBytes(16)).toString("base64url")}`
                : null;
            const credential = opaqueRouteId && params.contribution.verifierKind !== "capabilityUrl_v1"
                && !usesProviderWebhookSigningSecretV1(params.contribution.verifierKind)
                ? createGeneratedPluginWebhookCredentialMaterialV1({ randomBytes, verifierKind: params.contribution.verifierKind })
                : null;
            const route = opaqueRouteId
                ? await tx.pluginWebhookRoute.create({
                    data: {
                        opaqueRouteId,
                        verifierKind: params.contribution.verifierKind,
                        routingKind: params.contribution.routingKind,
                    },
                    select: { id: true, opaqueRouteId: true, enabled: true, revokedAt: true },
                })
                : sharedRoute;
            if (!route) throw new PluginWebhookEndpointStoreError("route_unavailable");

            const endpoint = await tx.pluginWebhookEndpoint.create({
                data: {
                    id: endpointId,
                    accountId: params.accountId,
                    pluginId: params.contribution.pluginId,
                    webhookContributionId: params.contribution.localId,
                    handlerActionId: params.contribution.handlerActionLocalId,
                    sourceInstanceId: params.input.sourceInstanceId,
                    checkId: params.input.setup.kind === "capabilityUrlV1" ? params.input.setup.checkId : "",
                    checkIdDigest: createPluginWebhookCheckIdDigestV1(params.input.setup.kind === "capabilityUrlV1" ? params.input.setup.checkId : ""),
                    ensureIdempotencyKey: params.input.idempotencyKey,
                    ensureRequestFingerprint: requestFingerprint,
                    setupKind: params.input.setup.kind,
                    routeId: route.id,
                    routingKind: params.contribution.routingKind,
                    providerInstallationId: shared?.installationId ?? null,
                    ...(binding ? { telegramStatusNoticeBinding: binding } : {}),
                    ...(effectiveRoutingPolicy ? { routingPolicy: effectiveRoutingPolicy } : {}),
                    ...(isDiscordGateway ? { providerConfirmedAt: new Date() } : {}),
                    targetMachineId: params.target.materialization.machineId,
                    targetMachineInstallationId: params.target.machineInstallationId,
                    targetMaterializationId: params.target.materialization.materializationId,
                    targetPluginVersion: params.target.pluginVersion,
                },
                select: { id: true, revision: true, enabled: true, revokedAt: true, providerConfirmedAt: true },
            });

            if (params.contribution.routingKind === "accountEndpoint" && !credential) {
                await tx.pluginWebhookRoute.update({ where: { id: route.id }, data: { accountEndpointId: endpoint.id } });
            }
            if (credential && isPluginWebhookSignedVerifierKindV1(params.contribution.verifierKind)) {
                const encryptedSecret = encryptPluginWebhookCredentialSecretV1({
                    routeId: route.id,
                    verifierKind: params.contribution.verifierKind,
                    credentialVersionId: credential.credentialVersionId,
                    secret: credential.secret,
                });
                const row = await tx.pluginWebhookCredential.create({
                    data: {
                        routeId: route.id,
                        credentialVersionId: credential.credentialVersionId,
                        verifierKind: params.contribution.verifierKind,
                        encryptedSecret,
                        state: "current",
                    },
                    select: { id: true },
                });
                await tx.pluginWebhookRoute.update({
                    where: { id: route.id },
                    data: { currentCredentialId: row.id, accountEndpointId: endpoint.id },
                });
            }
            await markPluginWebhookAccountChangedInTxV1(tx, {
                accountId: params.accountId,
                pluginId: params.contribution.pluginId,
            });
            publishHomeDiscordBindingChangeAfterCommit(tx, [params.input.setup.kind]);
            return PluginWebhookEndpointEnsureResultV1Schema.parse({
                webhookEndpointId: endpoint.id,
                revision: endpoint.revision,
                publicUrl: formatPluginWebhookEndpointPublicUrlV1(params.publicBaseUrl, route.opaqueRouteId),
                readiness: projectPluginWebhookEndpointReadinessV1({
                    endpointEnabled: endpoint.enabled,
                    endpointRevokedAt: endpoint.revokedAt,
                    routeEnabled: route.enabled,
                    routeRevokedAt: route.revokedAt,
                    // The binding was just created against the resolved current target.
                    targetStatus: "current",
                    providerConfirmedAt: endpoint.providerConfirmedAt,
                    // The creating response is the one that discloses the secret.
                    oneTimeCredentialDisclosureLost: false,
                    handlerActionId: params.contribution.handlerActionLocalId,
                }),
                ...(credential ? { oneTimeGeneratedSecret: credential.secret } : {}),
            });
    };
    if (params.tx) return await persist(params.tx);
    try {
        return await inTx(persist, { /* Endpoint target/revision mutations participate with webhook authority-before-fence readers. */ isolationLevel: "Serializable" });
    } catch (error) {
        if (error instanceof PluginWebhookEndpointStoreError) throw error;
        if (!isPrismaErrorCode(error, "P2002")) throw error;
        const raced = await readEnsureIdempotencyV1(params.accountId, params.input.idempotencyKey);
        if (raced) return projectEnsureRejoin(raced, requestFingerprint, params.publicBaseUrl);
        const deterministicConflict = await readEnsureDeterministicConflictV1(params);
        if (deterministicConflict) throw new PluginWebhookEndpointStoreError(deterministicConflict);
        throw error;
    }
}

export async function readPluginWebhookEndpointV1(params: Readonly<{
    accountId: string;
    webhookEndpointId: string;
    includeBrokerVerifier?: true;
    publicBaseUrl: string;
    /**
     * Read resolves claimable-target currentness itself. Without it the one
     * readiness projection would have to accept an unresolved target, and an
     * endpoint whose machine is gone would still read as `ready`.
     */
    resolveTarget: (params: Readonly<{
        accountId: string;
        target: ResolvedPluginWebhookTargetV1["materialization"];
    }>) => Awaitable<ResolvedPluginWebhookTargetV1 | null>;
}>): Promise<PluginWebhookEndpointReadResultV1> {
    const endpoint = await db.pluginWebhookEndpoint.findFirst({
        where: { id: params.webhookEndpointId, accountId: params.accountId },
        select: {
            id: true,
            revision: true,
            pluginId: true,
            webhookContributionId: true,
            sourceInstanceId: true,
            routingKind: true,
            providerInstallationId: true,
            setupKind: true,
            enabled: true,
            revokedAt: true,
            providerConfirmedAt: true,
            handlerActionId: true,
            routingPolicy: true,
            brokerEventPermissions: true,
            providerRepositoryHookId: true,
            createdAt: true,
            targetMachineId: true,
            targetMachineInstallationId: true,
            targetMaterializationId: true,
            targetPluginVersion: true,
            route: { select: { id: true, opaqueRouteId: true, enabled: true, revokedAt: true, verifierKind: true, privateBrokerCredential: true } },
        },
    });
    if (
        !endpoint
        || endpoint.pluginId === null
        || endpoint.webhookContributionId === null
        || endpoint.sourceInstanceId === null
        || (endpoint.routingKind !== "accountEndpoint" && endpoint.routingKind !== "providerInstallation")
    ) {
        throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
    }
    const { sourceInstanceId } = endpoint;
    const hostedRepository = endpoint.setupKind === HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND;
    const homeKept = endpoint.targetMachineId === null && endpoint.setupKind === "capabilityUrlV1" && endpoint.handlerActionId === null;
    const targetMaterialization = endpoint.targetMachineId === null || endpoint.targetMaterializationId === null ? null : {
        machineId: endpoint.targetMachineId,
        materializationId: endpoint.targetMaterializationId,
        pluginId: endpoint.pluginId,
    };
    if (!homeKept && !hostedRepository && (!targetMaterialization || endpoint.targetMachineInstallationId === null || endpoint.targetPluginVersion === null)) {
        throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
    }
    const resolved = targetMaterialization && await params.resolveTarget({
        accountId: params.accountId,
        target: targetMaterialization,
    });
    // The frozen target is what a claim authenticates against, so a resolved
    // materialization that no longer carries the frozen installation/version is
    // not this endpoint's target.
    const targetStatus = (hostedRepository || (homeKept
        ? await inReadSnapshot(tx => hasHomeHeartbeatCheckInTx(tx, params.accountId, sourceInstanceId))
        : resolved?.machineInstallationId === endpoint.targetMachineInstallationId
            && resolved?.pluginVersion === endpoint.targetPluginVersion))
        ? "current" as const
        : "unavailable" as const;
    const senderPolicyKind = readPluginWebhookSenderPolicyKindV1(endpoint.route.verifierKind);
    const routingPolicy = readPublicWebhookRoutingPolicyV1(endpoint.pluginId, endpoint.webhookContributionId, endpoint.routingPolicy);
    const brokerVerifier = params.includeBrokerVerifier
        ? projectBrokerWebhookVerifier(endpoint.route, endpoint.providerRepositoryHookId,
            endpoint.routingKind === 'providerInstallation' ? { installationId: endpoint.providerInstallationId,
                brokerEventPermissions: endpoint.brokerEventPermissions } : undefined)
        : undefined;
    return PluginWebhookEndpointReadResultV1Schema.parse({
        ...(brokerVerifier ? { brokerVerifier } : {}),
        webhookEndpointId: endpoint.id,
        revision: endpoint.revision,
        contribution: { pluginId: endpoint.pluginId, localId: endpoint.webhookContributionId },
        ...(targetMaterialization ? { targetMaterialization } : {}),
        sourceInstanceId,
        routing: endpoint.routingKind,
        readiness: projectPluginWebhookEndpointReadinessV1({
            endpointEnabled: endpoint.enabled,
            endpointRevokedAt: endpoint.revokedAt,
            routeEnabled: endpoint.route.enabled,
            routeRevokedAt: endpoint.route.revokedAt,
            targetStatus,
            providerConfirmedAt: endpoint.providerConfirmedAt,
            oneTimeCredentialDisclosureLost: false,
            handlerActionId: endpoint.handlerActionId,
        }),
        ...(routingPolicy === null ? {} : { routingPolicy: PluginWebhookRoutingPolicyV1Schema.parse(routingPolicy) }),
        ...(senderPolicyKind ? { senderPolicyKind } : {}),
        publicUrl: formatPluginWebhookEndpointPublicUrlV1(params.publicBaseUrl, endpoint.route.opaqueRouteId),
        createdAt: endpoint.createdAt.getTime(),
        ...(endpoint.revokedAt ? { revokedAt: endpoint.revokedAt.getTime() } : {}),
    });
}

type PluginWebhookEndpointTargetCurrentnessV1 = Readonly<{
    pluginId: string;
    machineId: string;
    machineInstallationId: string;
    materializationId: string;
    version: string;
}>;

export type CurrentPluginWebhookEndpointTargetV1 = Readonly<{
    webhookEndpointId: string;
    revision: number;
    managedRepositoryHook?: true;
    webhookContribution: Readonly<{ pluginId: string; localId: string }>;
}>;

function currentPluginWebhookEndpointTargetWhere(params: Readonly<{
    accountId: string;
    target: PluginWebhookEndpointTargetCurrentnessV1;
    webhookEndpointId?: string;
    purpose?: "delivery" | "observation";
}>) {
    return {
        ...(params.webhookEndpointId === undefined ? {} : { id: params.webhookEndpointId }),
        accountId: params.accountId,
        pluginId: params.target.pluginId,
        targetMachineId: params.target.machineId,
        targetMachineInstallationId: params.target.machineInstallationId,
        targetMaterializationId: params.target.materializationId,
        targetPluginVersion: params.target.version,
        releasedAt: null,
        ...(params.purpose === "observation" ? {} : {
            enabled: true,
            revokedAt: null,
            route: { enabled: true, revokedAt: null },
        }),
    };
}

function projectCurrentPluginWebhookEndpointTargetV1(endpoint: Readonly<{
    id: string;
    revision: number;
    pluginId: string | null;
    webhookContributionId: string | null;
    providerRepositoryHookId: string | null;
}>): CurrentPluginWebhookEndpointTargetV1 | null {
    if (endpoint.pluginId === null || endpoint.webhookContributionId === null) return null;
    return {
        webhookEndpointId: endpoint.id,
        revision: endpoint.revision,
        ...(endpoint.providerRepositoryHookId === null ? {} : { managedRepositoryHook: true }),
        webhookContribution: {
            pluginId: endpoint.pluginId,
            localId: endpoint.webhookContributionId,
        },
    };
}

/**
 * Reads one current generic endpoint target without disclosing endpoint
 * routing or source facts to an Automation owner. Observation placement
 * survives route unavailability; delivery authority still requires an active
 * endpoint and route by default.
 */
export async function readCurrentPluginWebhookEndpointTargetTxV1(params: Readonly<{
    tx: Tx;
    accountId: string;
    webhookEndpointId: string;
    target: PluginWebhookEndpointTargetCurrentnessV1;
    purpose?: "delivery" | "observation";
}>): Promise<CurrentPluginWebhookEndpointTargetV1 | null> {
    const endpoint = await params.tx.pluginWebhookEndpoint.findFirst({
        where: currentPluginWebhookEndpointTargetWhere(params),
        select: {
            id: true,
            revision: true,
            pluginId: true,
            webhookContributionId: true,
            providerRepositoryHookId: true,
        },
    });
    return endpoint ? projectCurrentPluginWebhookEndpointTargetV1(endpoint) : null;
}

/**
 * Lists only generic endpoints currently targeted to one exact caller. The
 * Automation stored-definition reader consumes this bounded target view; it
 * remains separate from delivery custody and never exposes routing source
 * material.
 */
export async function listCurrentPluginWebhookEndpointTargetsTxV1(params: Readonly<{
    tx: Tx;
    accountId: string;
    target: PluginWebhookEndpointTargetCurrentnessV1;
    purpose?: "delivery" | "observation";
    webhookEndpointIds?: string[];
}>): Promise<readonly CurrentPluginWebhookEndpointTargetV1[]> {
    const endpoints = await params.tx.pluginWebhookEndpoint.findMany({
        where: {
            ...currentPluginWebhookEndpointTargetWhere(params),
            ...(params.webhookEndpointIds === undefined ? {} : { id: { in: params.webhookEndpointIds } }),
        },
        orderBy: { id: "asc" },
        select: {
            id: true,
            revision: true,
            pluginId: true,
            webhookContributionId: true,
            providerRepositoryHookId: true,
        },
    });
    return endpoints.flatMap((endpoint) => {
        const projected = projectCurrentPluginWebhookEndpointTargetV1(endpoint);
        return projected === null ? [] : [projected];
    });
}

/**
 * Checks the current generic endpoint target without disclosing endpoint
 * routing or source facts to a domain status writer.
 */
export async function isCurrentPluginWebhookEndpointTargetTxV1(params: Readonly<{
    tx: Tx;
    accountId: string;
    webhookEndpointId: string;
    target: PluginWebhookEndpointTargetCurrentnessV1;
}>): Promise<boolean> {
    return (await readCurrentPluginWebhookEndpointTargetTxV1(params)) !== null;
}

async function readOperationV1(tx: Tx, params: Readonly<{
    accountId: string;
    endpointId: string;
    operationKind: "revoke" | "retarget" | "rotateUrl";
    idempotencyKey: string;
    expectedRevision: number;
    target?: Readonly<{ machineId: string; materializationId: string; pluginId: string }>;
}>) {
    const operation = await tx.pluginWebhookEndpointOperation.findUnique({
        where: {
            endpointId_idempotencyKey: {
                endpointId: params.endpointId,
                idempotencyKey: params.idempotencyKey,
            },
        },
    });
    if (!operation) return null;
    if (
        operation.accountId !== params.accountId
        || operation.operationKind !== params.operationKind
        || operation.expectedRevision !== params.expectedRevision
        || operation.requestTargetMachineId !== (params.target?.machineId ?? null)
        || operation.requestTargetMaterializationId !== (params.target?.materializationId ?? null)
        || operation.requestTargetPluginId !== (params.target?.pluginId ?? null)
    ) {
        throw new PluginWebhookEndpointStoreError("idempotency_conflict");
    }
    return operation;
}

/** The triggers that still receive through an endpoint. */
export function livePluginWebhookConsumerWhereV1(accountId: string, webhookEndpointId: string) {
    return { webhookEndpointId, deletedAt: null, automation: { accountId, deletedAt: null, OR: [
        { deploymentEnvironmentId: null }, { deploymentEnvironment: { deletedAt: null } },
    ] } };
}

type RevokePluginWebhookEndpointParams = Readonly<{
    tx?: Tx;
    accountId: string;
    webhookEndpointId: string;
    expectedRevision: number;
    idempotencyKey: string;
    onlyIfUnused?: true;
    now?: Date;
}>;

/** Only a caller that asks to spare a used endpoint can be told that it is in use. */
export function revokePluginWebhookEndpointV1(params: RevokePluginWebhookEndpointParams & Readonly<{ onlyIfUnused?: undefined }>):
    Promise<PluginWebhookEndpointRevokeResultV1 & Readonly<{ kind: "revoked" | "alreadyRevoked" }>>;
export function revokePluginWebhookEndpointV1(params: RevokePluginWebhookEndpointParams): Promise<PluginWebhookEndpointRevokeResultV1>;
export async function revokePluginWebhookEndpointV1(params: RevokePluginWebhookEndpointParams): Promise<PluginWebhookEndpointRevokeResultV1> {
    const now = params.now ?? new Date();
    const persist = async (tx: Tx): Promise<PluginWebhookEndpointRevokeResultV1> => {
        const prior = await readOperationV1(tx, {
            accountId: params.accountId,
            endpointId: params.webhookEndpointId,
            operationKind: "revoke",
            idempotencyKey: params.idempotencyKey,
            expectedRevision: params.expectedRevision,
        });
        if (prior) {
            return PluginWebhookEndpointRevokeResultV1Schema.parse({
                kind: prior.resultKind,
                webhookEndpointId: params.webhookEndpointId,
                revision: prior.resultRevision,
            });
        }
        const endpoint = await tx.pluginWebhookEndpoint.findFirst({
            where: { id: params.webhookEndpointId, accountId: params.accountId },
            select: { revision: true, enabled: true, revokedAt: true, routingKind: true, routeId: true, pluginId: true,
                ensureIdempotencyKey: true, setupKind: true },
        });
        if (!endpoint) throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
        if (endpoint.revision !== params.expectedRevision) throw new PluginWebhookEndpointStoreError("idempotency_conflict");
        if (params.onlyIfUnused && await tx.automationTrigger.findFirst({
            where: livePluginWebhookConsumerWhereV1(params.accountId, params.webhookEndpointId),
            select: { id: true },
        })) {
            return { kind: "inUse", webhookEndpointId: params.webhookEndpointId, revision: endpoint.revision };
        }
        const revision = endpoint.enabled && endpoint.revokedAt === null
            ? endpoint.revision + 1
            : endpoint.revision;
        if (revision !== endpoint.revision) {
            const updated = await tx.pluginWebhookEndpoint.updateMany({
                where: { id: params.webhookEndpointId, accountId: params.accountId, revision: params.expectedRevision, enabled: true, revokedAt: null },
                data: { enabled: false, revokedAt: now, revision: { increment: 1 },
                    ...(isManagedGithubEndpointKey(endpoint.ensureIdempotencyKey)
                        ? { releasedAt: now, sourceInstanceId: null, ensureIdempotencyKey: null } : {}) },
            });
            if (updated.count !== 1) throw new PluginWebhookEndpointStoreError("idempotency_conflict");
            if (endpoint.routingKind === "accountEndpoint") {
                await revokePluginWebhookAccountEndpointRouteV1(tx, endpoint.routeId, params.webhookEndpointId, now);
            }
            publishHomeDiscordBindingChangeAfterCommit(tx, [endpoint.setupKind]);
        }
        const result = PluginWebhookEndpointRevokeResultV1Schema.parse({
            kind: revision === endpoint.revision ? "alreadyRevoked" : "revoked",
            webhookEndpointId: params.webhookEndpointId,
            revision,
        });
        await tx.pluginWebhookEndpointOperation.create({
            data: {
                endpointId: params.webhookEndpointId,
                accountId: params.accountId,
                operationKind: "revoke",
                idempotencyKey: params.idempotencyKey,
                expectedRevision: params.expectedRevision,
                resultKind: result.kind,
                resultRevision: result.revision,
            },
        });
        if (revision !== endpoint.revision && endpoint.pluginId !== null) {
            await markPluginWebhookAccountChangedInTxV1(tx, {
                accountId: params.accountId,
                pluginId: endpoint.pluginId,
            });
        }
        return result;
    };
    // "Unused" must still hold at commit: a trigger is attached in a Serializable transaction that reads this endpoint.
    return params.tx ? persist(params.tx) : inTx(persist, { isolationLevel: params.onlyIfUnused ? "Serializable" : "ReadCommitted" });
}

/** Shared retirement for endpoint revocation and capability-address replacement. */
async function revokePluginWebhookAccountEndpointRouteV1(tx: Tx, routeId: string, endpointId: string, now: Date, releaseBinding = false): Promise<void> {
    await tx.pluginWebhookRoute.updateMany({ where: { id: routeId, accountEndpointId: endpointId },
        data: { enabled: false, revokedAt: now, ...(releaseBinding ? { accountEndpointId: null } : {}) } });
}

/** Replace only the URL capability. The stable check keeps its latest admitted receipt. */
export async function rotatePluginWebhookHeartbeatEndpointV1(params: Readonly<{
    tx: Tx; accountId: string; webhookEndpointId: string; expectedRevision: number; idempotencyKey: string;
}>): Promise<Readonly<{ kind: 'rotated'; webhookEndpointId: string; revision: number }>> {
    const { tx } = params;
    const prior = await readOperationV1(tx, { accountId: params.accountId, endpointId: params.webhookEndpointId,
        operationKind: 'rotateUrl', expectedRevision: params.expectedRevision, idempotencyKey: params.idempotencyKey });
    if (prior) return { kind: 'rotated', webhookEndpointId: params.webhookEndpointId, revision: prior.resultRevision };
    const endpoint = await tx.pluginWebhookEndpoint.findFirst({ where: { id: params.webhookEndpointId, accountId: params.accountId,
        setupKind: 'capabilityUrlV1', handlerActionId: null, enabled: true, revokedAt: null },
        select: { revision: true, routeId: true, pluginId: true } });
    if (!endpoint) throw new PluginWebhookEndpointStoreError('endpoint_unavailable');
    if (endpoint.revision !== params.expectedRevision) throw new PluginWebhookEndpointStoreError('idempotency_conflict');
    const route = await tx.pluginWebhookRoute.create({ data: { opaqueRouteId: `wh_route_${nodeRandomBytes(16).toString('base64url')}`,
        verifierKind: 'capabilityUrl_v1', routingKind: 'accountEndpoint' } });
    await revokePluginWebhookAccountEndpointRouteV1(tx, endpoint.routeId, params.webhookEndpointId, new Date(), true);
    const updated = await tx.pluginWebhookEndpoint.updateMany({ where: { id: params.webhookEndpointId, accountId: params.accountId,
        revision: params.expectedRevision, enabled: true, revokedAt: null }, data: { routeId: route.id, revision: { increment: 1 } } });
    if (updated.count !== 1) throw new PluginWebhookEndpointStoreError('idempotency_conflict');
    await tx.pluginWebhookRoute.update({ where: { id: route.id }, data: { accountEndpointId: params.webhookEndpointId } });
    const revision = endpoint.revision + 1;
    await tx.pluginWebhookEndpointOperation.create({ data: { endpointId: params.webhookEndpointId, accountId: params.accountId,
        operationKind: 'rotateUrl', idempotencyKey: params.idempotencyKey, expectedRevision: params.expectedRevision,
        resultKind: 'rotated', resultRevision: revision } });
    if (endpoint.pluginId) await markPluginWebhookAccountChangedInTxV1(tx, { accountId: params.accountId, pluginId: endpoint.pluginId });
    return { kind: 'rotated', webhookEndpointId: params.webhookEndpointId, revision };
}

export async function retargetPluginWebhookEndpointV1(params: Readonly<{
    tx?: Tx;
    accountId: string;
    webhookEndpointId: string;
    expectedRevision: number;
    idempotencyKey: string;
    target: ResolvedPluginWebhookTargetV1;
}>): Promise<PluginWebhookEndpointRetargetResultV1> {
    const persist = async (tx: Tx): Promise<PluginWebhookEndpointRetargetResultV1> => {
        const prior = await readOperationV1(tx, {
            accountId: params.accountId,
            endpointId: params.webhookEndpointId,
            operationKind: "retarget",
            idempotencyKey: params.idempotencyKey,
            expectedRevision: params.expectedRevision,
            target: params.target.materialization,
        });
        if (prior) {
            if (
                prior.resultPreviousTargetMachineId === null
                || prior.resultPreviousTargetMaterializationId === null
                || prior.resultPreviousTargetPluginId === null
                || prior.resultTargetMachineId === null
                || prior.resultTargetMaterializationId === null
                || prior.resultTargetPluginId === null
            ) {
                throw new PluginWebhookEndpointStoreError("idempotency_conflict");
            }
            return PluginWebhookEndpointRetargetResultV1Schema.parse({
                kind: "alreadyRetargeted",
                webhookEndpointId: params.webhookEndpointId,
                revision: prior.resultRevision,
                previousTargetMaterialization: {
                    machineId: prior.resultPreviousTargetMachineId,
                    materializationId: prior.resultPreviousTargetMaterializationId,
                    pluginId: prior.resultPreviousTargetPluginId,
                },
                targetMaterialization: {
                    machineId: prior.resultTargetMachineId,
                    materializationId: prior.resultTargetMaterializationId,
                    pluginId: prior.resultTargetPluginId,
                },
            });
        }
        const endpoint = await tx.pluginWebhookEndpoint.findFirst({
            where: { id: params.webhookEndpointId, accountId: params.accountId },
            select: {
                revision: true,
                pluginId: true,
                targetMachineId: true,
                targetMachineInstallationId: true,
                targetMaterializationId: true,
                targetPluginVersion: true,
            },
        });
        if (!endpoint) return { kind: "revisionConflict" };
        if (endpoint.revision !== params.expectedRevision) {
            return { kind: "revisionConflict", currentRevision: endpoint.revision };
        }
        if (
            endpoint.pluginId === null
            || endpoint.targetMachineId === null
            || endpoint.targetMachineInstallationId === null
            || endpoint.targetMaterializationId === null
            || endpoint.targetPluginVersion === null
            || params.target.materialization.pluginId !== endpoint.pluginId
        ) {
            return { kind: "targetUnavailable", currentRevision: endpoint.revision };
        }
        const previousTargetMaterialization = {
            machineId: endpoint.targetMachineId,
            materializationId: endpoint.targetMaterializationId,
            pluginId: endpoint.pluginId,
        };
        const updated = await tx.pluginWebhookEndpoint.updateMany({
            where: { id: params.webhookEndpointId, accountId: params.accountId, revision: params.expectedRevision },
            data: {
                previousTargetMachineId: endpoint.targetMachineId,
                previousTargetMachineInstallationId: endpoint.targetMachineInstallationId,
                previousTargetMaterializationId: endpoint.targetMaterializationId,
                previousTargetPluginVersion: endpoint.targetPluginVersion,
                targetMachineId: params.target.materialization.machineId,
                targetMachineInstallationId: params.target.machineInstallationId,
                targetMaterializationId: params.target.materialization.materializationId,
                targetPluginVersion: params.target.pluginVersion,
                revision: { increment: 1 },
            },
        });
        if (updated.count !== 1) return { kind: "revisionConflict", currentRevision: endpoint.revision };
        const result = PluginWebhookEndpointRetargetResultV1Schema.parse({
            kind: "retargeted",
            webhookEndpointId: params.webhookEndpointId,
            revision: endpoint.revision + 1,
            previousTargetMaterialization,
            targetMaterialization: params.target.materialization,
        });
        if (result.kind !== "retargeted" && result.kind !== "alreadyRetargeted") {
            throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
        }
        await tx.pluginWebhookEndpointOperation.create({
            data: {
                endpointId: params.webhookEndpointId,
                accountId: params.accountId,
                operationKind: "retarget",
                idempotencyKey: params.idempotencyKey,
                expectedRevision: params.expectedRevision,
                requestTargetMachineId: params.target.materialization.machineId,
                requestTargetMaterializationId: params.target.materialization.materializationId,
                requestTargetPluginId: params.target.materialization.pluginId,
                resultKind: result.kind,
                resultRevision: result.revision,
                resultPreviousTargetMachineId: result.previousTargetMaterialization.machineId,
                resultPreviousTargetMaterializationId: result.previousTargetMaterialization.materializationId,
                resultPreviousTargetPluginId: result.previousTargetMaterialization.pluginId,
                resultTargetMachineId: result.targetMaterialization.machineId,
                resultTargetMaterializationId: result.targetMaterialization.materializationId,
                resultTargetPluginId: result.targetMaterialization.pluginId,
            },
        });
        await markPluginWebhookAccountChangedInTxV1(tx, {
            accountId: params.accountId,
            pluginId: endpoint.pluginId,
        });
        return result;
    };
    return params.tx ? await persist(params.tx) : await inTx(persist, { /* Endpoint target/revision mutations participate with webhook authority-before-fence readers. */ isolationLevel: "Serializable" });
}

/**
 * Thin domain facade over the named transaction functions above. Resolution is
 * injected by the host adapter so endpoint persistence never becomes a second
 * owner of Availability or admitted plugin manifests.
 */
export function createPluginWebhookEndpointStoreV1(options: Readonly<{
    resolveTarget(params: Readonly<{
        tx?: Tx;
        accountId: string;
        target: ResolvedPluginWebhookTargetV1["materialization"];
    }>): Awaitable<ResolvedPluginWebhookTargetV1 | null>;
    resolveContribution(params: Readonly<{
        tx?: Tx;
        accountId: string;
        contribution: Readonly<{ pluginId: string; localId: string }>;
        target: ResolvedPluginWebhookTargetV1;
    }>): Awaitable<ResolvedPluginWebhookContributionV1 | null>;
    authorizeSharedInstallation?: AuthorizeSharedInstallationV1;
    validateTelegramStatusNoticeBinding?: typeof validateHostedTelegramStatusNoticeBinding;
    resolvePublicBaseUrl(): string | null;
    randomBytes?: (length: number) => Uint8Array;
}>): PluginWebhookEndpointStoreV1 {
    const resolvePublicBaseUrl = (): string => {
        const publicBaseUrl = options.resolvePublicBaseUrl();
        if (!publicBaseUrl) throw new PluginWebhookEndpointStoreError("route_unavailable");
        return publicBaseUrl;
    };

    return {
        ensure: async (input) => {
            const resolved: {
                value: Readonly<{
                    target: ResolvedPluginWebhookTargetV1;
                    contribution: ResolvedPluginWebhookContributionV1;
                    publicBaseUrl: string;
                }> | null;
            } = { value: null };
            const { accountId, ...actionInput } = input;
            if (input.webhookContribution.pluginId === TELEGRAM_CHANNEL_PLUGIN_ID
                && input.webhookContribution.localId === TELEGRAM_UPDATES_WEBHOOK_ID && readPrivateDeploymentBrokerOrigin()) {
                throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
            }
            const resolveEnsureTarget = async (tx: Tx) => {
                const target = await options.resolveTarget({
                    tx, accountId, target: input.targetMaterialization,
                });
                if (!target) throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
                const contribution = await options.resolveContribution({
                    tx, accountId, contribution: input.webhookContribution, target,
                });
                if (!contribution) throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
                return { target, contribution, publicBaseUrl: resolvePublicBaseUrl() };
            };
            const binding = input.setup.kind === "accountEndpointV1" ? input.setup.telegramStatusNoticeBinding : undefined;
            try {
                if (binding) {
                    const replay = await inReadSnapshot(async (tx) => {
                        const { target, contribution, publicBaseUrl } = await resolveEnsureTarget(tx);
                        if (!isTelegramStatusNoticeContribution(contribution)) {
                            throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
                        }
                        const existing = await readEnsureIdempotencyV1(accountId, input.idempotencyKey, tx);
                        return existing ? projectEnsureRejoin(existing, ensureFingerprint({ input: actionInput, contribution, target }), publicBaseUrl) : null;
                    });
                    if (replay) return replay;
                    if (!options.validateTelegramStatusNoticeBinding) throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
                    // The provider probe belongs outside the endpoint write transaction. Replay
                    // consumes the binding previously admitted under this exact ensure key.
                    const validated = await options.validateTelegramStatusNoticeBinding({ requesterAccountId: accountId, binding });
                    if (!validated.ok) throw new PluginWebhookEndpointStoreError(validated.error);
                }
                return await inTx(async (tx) => {
                    resolved.value = await resolveEnsureTarget(tx);
                    return await ensurePluginWebhookEndpointV1({
                        tx,
                        accountId,
                        input: actionInput,
                        ...resolved.value,
                        ...(binding ? { [telegramStatusNoticeBindingValidated]: true } : {}),
                        randomBytes: options.randomBytes,
                        authorizeSharedInstallation: options.authorizeSharedInstallation,
                    });
                }, { /* Endpoint target/revision mutations participate with webhook authority-before-fence readers. */ isolationLevel: "Serializable" });
            } catch (error) {
                if (error instanceof PluginWebhookEndpointStoreError) throw error;
                if (!isPrismaErrorCode(error, "P2002") || !resolved.value) throw error;
                const requestFingerprint = ensureFingerprint({
                    input: actionInput,
                    contribution: resolved.value.contribution,
                    target: resolved.value.target,
                });
                const raced = await readEnsureIdempotencyV1(accountId, input.idempotencyKey);
                if (raced) return projectEnsureRejoin(raced, requestFingerprint, resolved.value.publicBaseUrl);
                const deterministicConflict = await readEnsureDeterministicConflictV1({
                    accountId,
                    input: actionInput,
                    contribution: resolved.value.contribution,
                });
                if (deterministicConflict) throw new PluginWebhookEndpointStoreError(deterministicConflict);
                throw error;
            }
        },
        read: async (input) => await readPluginWebhookEndpointV1({
            ...input,
            publicBaseUrl: resolvePublicBaseUrl(),
            resolveTarget: options.resolveTarget,
        }),
        revoke: revokePluginWebhookEndpointV1,
        retarget: async (input) => await inTx(async (tx) => {
            const target = await options.resolveTarget({
                tx,
                accountId: input.accountId,
                target: input.targetMaterialization,
            });
            if (!target) throw new PluginWebhookEndpointStoreError("endpoint_unavailable");
            const endpoint = await tx.pluginWebhookEndpoint.findFirst({
                where: { id: input.webhookEndpointId, accountId: input.accountId },
                select: {
                    revision: true,
                    pluginId: true,
                    webhookContributionId: true,
                    handlerActionId: true,
                    routingKind: true,
                    route: { select: { verifierKind: true } },
                },
            });
            if (
                endpoint
                && endpoint.pluginId === target.materialization.pluginId
            ) {
                if (
                    endpoint.webhookContributionId === null
                ) {
                    return PluginWebhookEndpointRetargetResultV1Schema.parse({
                        kind: "incompatible",
                        currentRevision: endpoint.revision,
                    });
                }
                const contribution = await options.resolveContribution({
                    tx,
                    accountId: input.accountId,
                    contribution: {
                        pluginId: endpoint.pluginId,
                        localId: endpoint.webhookContributionId,
                    },
                    target,
                });
                if (
                    !contribution
                    || contribution.pluginId !== endpoint.pluginId
                    || contribution.localId !== endpoint.webhookContributionId
                    || contribution.handlerActionLocalId !== endpoint.handlerActionId
                    || contribution.routingKind !== endpoint.routingKind
                    || contribution.verifierKind !== endpoint.route.verifierKind
                ) {
                    return PluginWebhookEndpointRetargetResultV1Schema.parse({
                        kind: "incompatible",
                        currentRevision: endpoint.revision,
                    });
                }
            }
            return await retargetPluginWebhookEndpointV1({
                tx,
                accountId: input.accountId,
                webhookEndpointId: input.webhookEndpointId,
                expectedRevision: input.expectedRevision,
                idempotencyKey: input.idempotencyKey,
                target,
            });
        }, { /* Endpoint target/revision mutations participate with webhook authority-before-fence readers. */ isolationLevel: "Serializable" }),
    };
}

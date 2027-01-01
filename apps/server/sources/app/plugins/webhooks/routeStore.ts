import type { BrokerPermissionRefV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import type { PluginMachineMaterializationRefV1 } from '@happier-dev/protocol/plugins/availability/materializationRefV1';
import { DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1, type PluginWebhookVerifierV1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { buildSep3415EventSourceIdentityV1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { PluginWebhookRoutingPolicyV1Schema, type PluginWebhookRoutingPolicyV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { randomBytes } from 'node:crypto';

import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";

import { createInitialPluginWebhookCredentialTxV1, reconcilePluginWebhookCredentialTxV1 } from "./credentialStore";
import { createGeneratedPluginWebhookCredentialMaterialV1 } from "./credentialMaterial";
import { isSep3415WebhookContributionV1, readStoredSep3415SubscriptionMetadata } from "./sep3415SubscriptionMetadata";
import {
    DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1,
    HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND,
    isEndpointSetupCompatibleWithRoutingKindV1,
    isPluginWebhookRoutingKindV1,
    isPluginWebhookRoutingPolicyCompatibleV1,
    type PluginWebhookRoutingKindV1,
} from "./routingKind";
import { BrokerWebhookVerifierSettingsV1Schema, StoredPrivateWebhookBindingV1Schema, StoredSharedGitHubWebhookBindingV1Schema, type SharedGitHubWebhookVerifierReferenceV1,
    type StoredPrivateWebhookReferenceV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { isPluginWebhookRouteVerifierKindV1, isPluginWebhookSignedVerifierKindV1 } from "./verifiers/catalog";
import { disableWebhookPermissionTriggersInTx } from "@/app/automations/automationEnabledTransition";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { readEnabledAutomationTriggerRefsInTx } from "@/app/automations/automationRunAdmissionService";

type StoredWebhookPermissionRefV1 = BrokerPermissionRefV1 & Readonly<{
    trigger?: Readonly<{ automationId: string; triggerId: string }>;
}>;

export type ActivePluginWebhookRouteV1 = Readonly<{
    routeId: string;
    verifierKind: PluginWebhookVerifierV1['kind'];
    routingKind: PluginWebhookRoutingKindV1;
    policyVersion: 1;
    capabilityDelivery?: "handler" | "recordReceiptOnly";
    /** Null denotes withdrawn or an unreadable registration. Omission denotes ordinary Home custody. */
    privateCredential?: StoredPrivateWebhookReferenceV1 | null;
    eventPermissions?: readonly BrokerPermissionRefV1[];
    homeToken?: Readonly<{ contribution: { pluginId: string; localId: string }; repositoryOrigin?: string }>;
    sharedGithub?: Readonly<{
        reference: SharedGitHubWebhookVerifierReferenceV1;
        endpointPermissions: Readonly<Record<string, readonly StoredWebhookPermissionRefV1[]>>;
    }>;
    hasHomeVerifier?: true;
}>;

export type ActivePluginWebhookEndpointV1 = Readonly<{
    endpointId: string;
    revision: number;
    accountId: string;
    pluginId: string;
    webhookContributionId: string;
    handlerActionId: string;
    sourceInstanceId: string;
    routingKind: PluginWebhookRoutingKindV1;
    providerInstallationId: string | null;
    routingPolicy?: PluginWebhookRoutingPolicyV1;
    targetMaterialization: PluginMachineMaterializationRefV1;
    targetMachineInstallationId: string;
    targetPluginVersion: string;
    sep3415SetupPending?: true;
    sep3415EncryptedAccount?: true;
    sep3415SourceIdentity?: string;
    sep3415EventName?: string;
}>;

const ENDPOINT_ROUTE_SELECT_V1 = {
    id: true,
    accountId: true,
    pluginId: true,
    webhookContributionId: true,
    handlerActionId: true,
    sourceInstanceId: true,
    ensureIdempotencyKey: true,
    providerRepositoryHookId: true,
    setupKind: true,
    routeId: true,
    routingKind: true,
    providerInstallationId: true,
    routingPolicy: true,
    revision: true,
    enabled: true,
    revokedAt: true,
    releasedAt: true,
    targetMachineId: true,
    targetMachineInstallationId: true,
    targetMaterializationId: true,
    targetPluginVersion: true,
    account: { select: { encryptionMode: true } },
} as const;

const activeRouteV1 = { enabled: true, revokedAt: null } as const;
const activeEndpointV1 = { ...activeRouteV1, releasedAt: null } as const;

export const activePluginWebhookEndpointWithRouteWhereV1 = { ...activeEndpointV1, route: activeRouteV1 } as const;

export async function findActivePluginWebhookRouteV1(opaqueRouteId: string): Promise<ActivePluginWebhookRouteV1 | null> {
    const route = await db.pluginWebhookRoute.findUnique({
        where: { opaqueRouteId },
        select: {
            id: true,
            verifierKind: true,
            routingKind: true,
            policyVersion: true,
            enabled: true,
            revokedAt: true,
            accountEndpoint: { select: { id: true, accountId: true, revision: true, enabled: true, revokedAt: true, releasedAt: true, handlerActionId: true } },
            privateBrokerCredential: true,
            currentCredentialId: true,
            previousCredentialId: true,
        },
    });
    if (
        !route
        || route.enabled !== activeRouteV1.enabled
        || route.revokedAt !== activeRouteV1.revokedAt
        || (!isPluginWebhookSignedVerifierKindV1(route.verifierKind) && route.verifierKind !== "capabilityUrl_v1")
        || !isPluginWebhookRoutingKindV1(route.routingKind)
        || route.policyVersion !== 1
    ) {
        return null;
    }
    const sharedGithub = route.verifierKind === 'github_hmac_sha256_v1' && route.routingKind === 'providerInstallation'
        ? StoredSharedGitHubWebhookBindingV1Schema.safeParse(route.privateBrokerCredential).data : undefined;
    const stored = route.privateBrokerCredential === null || sharedGithub ? null
        : StoredPrivateWebhookBindingV1Schema.safeParse(route.privateBrokerCredential);
    const active = stored?.data?.active ? stored.data : undefined;
    const endpoint = route.accountEndpoint;
    const entry = active?.signedVerifierEntry?.entry;
    const pin = BrokerWebhookVerifierSettingsV1Schema.safeParse(entry?.settings.webhookVerifier).data;
    const homeToken = active?.repositoryRegistration?.confirmed && pin?.homeToken && pin.kind === route.verifierKind
        && entry && 'service' in entry.ref && route.currentCredentialId
        ? { contribution: entry.ref.service, repositoryOrigin: pin.repositoryOrigin } : undefined;
    const eventPermissions = active && "endpoint" in active.reference && endpoint?.accountId
        && endpoint.enabled && !endpoint.revokedAt && !endpoint.releasedAt
        && endpoint.id === active.reference.endpoint.endpointId
        ? await projectEnabledPermissions(active.eventPermissions, endpoint.accountId) : undefined;
    return {
        ...(sharedGithub ? { sharedGithub: { reference: sharedGithub.reference,
            endpointPermissions: sharedGithub.endpointPermissions ?? {} } } : {}),
        ...(eventPermissions?.length ? { eventPermissions } : {}),
        ...(homeToken ? { homeToken } : {}),
        routeId: route.id,
        verifierKind: route.verifierKind,
        ...(route.verifierKind === 'slack_events_hmac_v1' && (route.currentCredentialId || route.previousCredentialId)
            ? { hasHomeVerifier: true as const } : {}),
        ...(stored === null ? {} : { privateCredential: stored.success && stored.data.active ? stored.data.reference : null }),
        routingKind: route.routingKind,
        policyVersion: 1,
        ...(route.verifierKind === "capabilityUrl_v1" ? {
            capabilityDelivery: route.accountEndpoint?.handlerActionId ? "handler" as const : "recordReceiptOnly" as const,
        } : {}),
    };
}

export async function readEnabledSharedGitHubEndpointPermissionsV1(
    sharedGithub: Readonly<NonNullable<ActivePluginWebhookRouteV1['sharedGithub']>>,
    endpoint: Pick<ActivePluginWebhookEndpointV1, 'endpointId' | 'accountId'>,
): Promise<readonly BrokerPermissionRefV1[] | undefined> {
    return projectEnabledPermissions(sharedGithub.endpointPermissions[endpoint.endpointId], endpoint.accountId);
}

async function projectEnabledPermissions(
    permissions: readonly StoredWebhookPermissionRefV1[] | undefined,
    accountId: string,
): Promise<readonly BrokerPermissionRefV1[] | undefined> {
    if (!permissions) return undefined;
    const triggerRefs = permissions.flatMap(permission => {
        const trigger = permission.trigger;
        return trigger ? [{ accountId, automationId: trigger.automationId, triggerId: trigger.triggerId }] : [];
    });
    const enabledAutomationTriggerKeys = await readEnabledAutomationTriggerRefsInTx(db, triggerRefs);
    return permissions
        .filter(permission => {
            const trigger = permission.trigger;
            return !trigger || enabledAutomationTriggerKeys.has(`${accountId}:${trigger.automationId}:${trigger.triggerId}`);
        })
        .map(({ permissionId, permissionDigest }) => ({ permissionId, permissionDigest }));
}

function sameSharedGitHubReference(a: SharedGitHubWebhookVerifierReferenceV1, b: SharedGitHubWebhookVerifierReferenceV1): boolean {
    return a.homeId === b.homeId && a.brokerId === b.brokerId && a.entryDigest === b.entryDigest;
}

async function disableSharedGitHubPermissionTriggersInTx(tx: Tx, routeId: string,
    permissions: NonNullable<ActivePluginWebhookRouteV1['sharedGithub']>['endpointPermissions'],
): Promise<void> {
    const endpointIds = Object.keys(permissions).filter(id => permissions[id]?.some(permission => permission.trigger));
    const bindings: Parameters<typeof disableWebhookPermissionTriggersInTx>[1][number][] = [];
    for (const ids of portableQueryChunks({ values: endpointIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const endpoints = await tx.pluginWebhookEndpoint.findMany({
            where: { routeId, id: { in: [...ids] } }, select: { id: true, accountId: true },
        });
        for (const { id, accountId } of endpoints) {
            if (accountId === null) continue;
            for (const { trigger } of permissions[id] ?? []) {
                if (trigger) bindings.push({ accountId, endpointId: id, ...trigger });
            }
        }
    }
    await disableWebhookPermissionTriggersInTx(tx, bindings);
}

export async function resolveSignedSharedWebhookRouteInTxV1(tx: Tx, input: Readonly<{
    opaqueRouteId: string;
    contribution: Readonly<{ pluginId: string; localId: string }>;
    verifierKind: "github_hmac_sha256_v1" | "slack_events_hmac_v1";
    initialSecret?: string;
    configuredSecret?: string;
    privateVerification?: true;
    sharedGithub?: SharedGitHubWebhookVerifierReferenceV1;
    replacesSharedGithub?: SharedGitHubWebhookVerifierReferenceV1;
    readOnly?: true;
}>): Promise<Readonly<{ id: string }> | null> {
    const operator = { operatorPluginId: input.contribution.pluginId, operatorWebhookContributionId: input.contribution.localId };
    const select = {
        id: true, opaqueRouteId: true, routingKind: true, verifierKind: true,
        enabled: true, revokedAt: true, policyVersion: true, currentCredentialId: true, previousCredentialId: true,
        privateBrokerCredential: true,
    } as const;
    const where = { operatorPluginId_operatorWebhookContributionId: operator };
    let route = await tx.pluginWebhookRoute.findUnique({ where, select });
    if (!route && !input.readOnly && !input.replacesSharedGithub && (input.initialSecret !== undefined || input.privateVerification || input.sharedGithub)) {
        route = await tx.pluginWebhookRoute.upsert({
            where, select, update: {},
            create: { ...operator, opaqueRouteId: input.opaqueRouteId, routingKind: "providerInstallation", verifierKind: input.verifierKind },
        });
    }
    if (!route || route.opaqueRouteId !== input.opaqueRouteId || route.routingKind !== "providerInstallation"
        || route.verifierKind !== input.verifierKind || route.policyVersion !== 1 || !route.enabled || route.revokedAt !== null) return null;
    if (input.sharedGithub) {
        const previous = StoredSharedGitHubWebhookBindingV1Schema.safeParse(route.privateBrokerCredential).data;
        if (input.replacesSharedGithub) {
            if (input.readOnly || !previous || !sameSharedGitHubReference(previous.reference, input.replacesSharedGithub)) return null;
            if (sameSharedGitHubReference(previous.reference, input.sharedGithub)) return { id: route.id };
            await disableSharedGitHubPermissionTriggersInTx(tx, route.id, previous.endpointPermissions ?? {});
        } else {
            if (previous && sameSharedGitHubReference(previous.reference, input.sharedGithub)) return { id: route.id };
            if (input.readOnly || route.privateBrokerCredential !== null) return null;
        }
        await tx.pluginWebhookRoute.update({ where: { id: route.id }, data: {
            privateBrokerCredential: { reference: input.sharedGithub }, currentCredentialId: null, previousCredentialId: null,
        } });
        if (route.currentCredentialId || route.previousCredentialId) {
            await tx.pluginWebhookCredential.deleteMany({ where: { routeId: route.id } });
        }
        return { id: route.id };
    }
    if (input.privateVerification) {
        await tx.pluginWebhookRoute.update({ where: { id: route.id }, data: { currentCredentialId: null, previousCredentialId: null } });
        await tx.pluginWebhookCredential.deleteMany({ where: { routeId: route.id } });
        return { id: route.id };
    }
    if (route.currentCredentialId === null) {
        const secret = input.configuredSecret ?? input.initialSecret;
        if (secret === undefined) return null;
        const { credentialVersionId } = createGeneratedPluginWebhookCredentialMaterialV1();
        await createInitialPluginWebhookCredentialTxV1(tx, { routeId: route.id, credentialVersionId, secret });
    } else if (input.configuredSecret !== undefined) {
        await reconcilePluginWebhookCredentialTxV1(tx, {
            routeId: route.id, verifierKind: input.verifierKind, currentCredentialId: route.currentCredentialId,
            secret: input.configuredSecret,
        });
    }
    return { id: route.id };
}

const discordGatewayRouteV1 = { routingKind: 'providerInstallation', verifierKind: DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 } as const;

/** Provision the single Home-owned private route during Discord setup. */
export async function ensureDiscordGatewayWebhookRouteV1(contribution: Readonly<{
    pluginId: string;
    localId: string;
}>): Promise<ActivePluginWebhookRouteV1 | null> {
    const operator = { operatorPluginId: contribution.pluginId, operatorWebhookContributionId: contribution.localId };
    const route = await db.pluginWebhookRoute.upsert({
        where: { operatorPluginId_operatorWebhookContributionId: operator },
        create: { ...operator, opaqueRouteId: `wh_route_${randomBytes(16).toString('base64url')}`, ...discordGatewayRouteV1 },
        update: {},
        select: { id: true, enabled: true, revokedAt: true, policyVersion: true, verifierKind: true, routingKind: true },
    });
    if (!route.enabled || route.revokedAt !== null || route.policyVersion !== 1
        || route.verifierKind !== discordGatewayRouteV1.verifierKind || route.routingKind !== discordGatewayRouteV1.routingKind) return null;
    return { routeId: route.id, policyVersion: 1, ...discordGatewayRouteV1 };
}

/** Read the Home's bound Discord route once at startup and after committed binding changes. */
export async function readDiscordGatewayRouteWithActiveBindingV1(contribution: Readonly<{
    pluginId: string;
    localId: string;
}>): Promise<ActivePluginWebhookRouteV1 | null> {
    const route = await db.pluginWebhookRoute.findFirst({
        where: {
            operatorPluginId: contribution.pluginId,
            operatorWebhookContributionId: contribution.localId,
            ...discordGatewayRouteV1,
            ...activeRouteV1,
            policyVersion: 1,
            endpoints: { some: { ...activeEndpointV1, routingKind: discordGatewayRouteV1.routingKind,
                setupKind: DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1, accountId: { not: null }, providerInstallationId: { not: null } } },
        },
        select: { id: true },
    });
    return route ? { routeId: route.id, policyVersion: 1, ...discordGatewayRouteV1 } : null;
}

function projectActiveEndpointV1(
    resolved: Awaited<ReturnType<typeof readEndpointForRouteV1>>,
    routingKind: PluginWebhookRoutingKindV1,
): ActivePluginWebhookEndpointV1 | null {
    if (!resolved) return null;
    const { endpoint, verifierKind } = resolved;
    const isSep3415McpEndpoint = verifierKind === "standard_webhooks_v1"
        && isSep3415WebhookContributionV1(endpoint.pluginId, endpoint.webhookContributionId);
    if (
        endpoint.enabled !== activeEndpointV1.enabled
        || endpoint.revokedAt !== activeEndpointV1.revokedAt
        || endpoint.releasedAt !== activeEndpointV1.releasedAt
        || endpoint.routingKind !== routingKind
        || endpoint.accountId === null
        || endpoint.pluginId === null
        || endpoint.webhookContributionId === null
        || endpoint.handlerActionId === null
        || endpoint.sourceInstanceId === null
        || (!isSep3415McpEndpoint && endpoint.setupKind !== HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND && (
            endpoint.targetMachineId === null
            || endpoint.targetMachineInstallationId === null
            || endpoint.targetMaterializationId === null
            || endpoint.targetPluginVersion === null
        ))
    ) {
        return null;
    }
    if (
        !isEndpointSetupCompatibleWithRoutingKindV1({
            routingKind,
            setupKind: endpoint.setupKind,
            providerInstallationId: endpoint.providerInstallationId,
        })
    ) {
        return null;
    }
    const subscription = isSep3415McpEndpoint ? readStoredSep3415SubscriptionMetadata(endpoint.routingPolicy) : null;
    const storedPolicy = endpoint.routingPolicy == null || subscription
        ? undefined
        : PluginWebhookRoutingPolicyV1Schema.safeParse(endpoint.routingPolicy);
    if (storedPolicy && !storedPolicy.success) return null;
    const routingPolicy = storedPolicy?.data;
    const sep3415SourceIdentity = subscription?.serverId && subscription.eventName ? buildSep3415EventSourceIdentityV1({
        serverId: subscription.serverId, eventName: subscription.eventName, input: subscription.inputArgs,
    }) : undefined;
    if (!isPluginWebhookRoutingPolicyCompatibleV1({
        verifierKind,
        routingPolicy,
    })) {
        return null;
    }
    return {
        endpointId: endpoint.id,
        revision: endpoint.revision,
        accountId: endpoint.accountId,
        pluginId: endpoint.pluginId,
        webhookContributionId: endpoint.webhookContributionId,
        handlerActionId: endpoint.handlerActionId,
        sourceInstanceId: endpoint.sourceInstanceId,
        routingKind,
        providerInstallationId: endpoint.providerInstallationId,
        ...(routingPolicy ? { routingPolicy } : {}),
        ...(sep3415SourceIdentity ? { sep3415SourceIdentity } : {}),
        ...(subscription?.eventName ? { sep3415EventName: subscription.eventName } : {}),
        ...(isSep3415McpEndpoint && endpoint.account?.encryptionMode === 'e2ee' ? { sep3415EncryptedAccount: true as const } : {}),
        targetMaterialization: {
            machineId: endpoint.targetMachineId ?? "",
            materializationId: endpoint.targetMaterializationId ?? "",
            pluginId: endpoint.pluginId,
        },
        targetMachineInstallationId: endpoint.targetMachineInstallationId ?? "",
        targetPluginVersion: endpoint.targetPluginVersion ?? "",
        ...(isSep3415McpEndpoint && endpoint.ensureIdempotencyKey !== null && endpoint.providerRepositoryHookId === null
            ? { sep3415SetupPending: true as const } : {}),
    };
}

async function readEndpointForRouteV1(params: Readonly<{
    routeId: string;
    routingKind: PluginWebhookRoutingKindV1;
    providerInstallationId?: string;
    providerParentInstallationId?: string;
}>) {
    const { routeId, routingKind, providerInstallationId, providerParentInstallationId } = params;
    const baseSelect = {
        enabled: true,
        revokedAt: true,
        verifierKind: true,
        routingKind: true,
        operatorPluginId: true,
        operatorWebhookContributionId: true,
        accountEndpointId: true,
    } as const;
    if (routingKind === "accountEndpoint") {
        const route = await db.pluginWebhookRoute.findUnique({
            where: { id: routeId },
            select: {
                ...baseSelect,
                accountEndpoint: { select: ENDPOINT_ROUTE_SELECT_V1 },
            },
        });
        if (
            !route
            || !route.enabled
            || route.revokedAt !== null
            || (!isPluginWebhookSignedVerifierKindV1(route.verifierKind) && route.verifierKind !== "capabilityUrl_v1")
            || route.routingKind !== routingKind
            || providerInstallationId !== undefined
            || route.operatorPluginId !== null
            || route.operatorWebhookContributionId !== null
            || route.accountEndpointId === null
            || route.accountEndpoint?.id !== route.accountEndpointId
            || route.accountEndpoint.routeId !== routeId
        ) {
            return null;
        }
        return { endpoint: route.accountEndpoint, verifierKind: route.verifierKind } as const;
    }

    const route = await db.pluginWebhookRoute.findUnique({
        where: { id: routeId },
        select: {
            ...baseSelect,
            endpoints: {
                where: {
                    providerInstallationId: providerInstallationId !== undefined && providerParentInstallationId !== undefined
                        ? { in: [providerInstallationId, providerParentInstallationId] }
                        : providerInstallationId ?? null,
                },
                take: 2,
                select: ENDPOINT_ROUTE_SELECT_V1,
            },
        },
    });
    if (
        !route
        || !route.enabled
        || route.revokedAt !== null
        || !isPluginWebhookRouteVerifierKindV1(route.verifierKind)
        || route.routingKind !== routingKind
        || providerInstallationId === undefined
        || providerInstallationId.length === 0
        || route.accountEndpointId !== null
        || route.operatorPluginId === null
        || route.operatorWebhookContributionId === null
        || (providerParentInstallationId === undefined && route.endpoints.length !== 1)
    ) {
        return null;
    }
    // A stored exact binding owns the thread even when it cannot admit delivery.
    const endpoint = route.endpoints.find(candidate => candidate.providerInstallationId === providerInstallationId)
        ?? (route.verifierKind === DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1
            ? route.endpoints.find(candidate => candidate.providerInstallationId === providerParentInstallationId)
            : undefined);
    if (
        !endpoint
        || endpoint.routeId !== routeId
        || endpoint.pluginId !== route.operatorPluginId
        || endpoint.webhookContributionId !== route.operatorWebhookContributionId
    ) {
        return null;
    }
    return { endpoint, verifierKind: route.verifierKind } as const;
}

export async function resolveActivePluginWebhookEndpointV1(
    params: Parameters<typeof readEndpointForRouteV1>[0],
): Promise<ActivePluginWebhookEndpointV1 | null> {
    const endpoint = await readEndpointForRouteV1(params);
    return projectActiveEndpointV1(endpoint, params.routingKind);
}

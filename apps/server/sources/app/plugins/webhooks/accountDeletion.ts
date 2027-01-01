import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import type { Tx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import { publishHomeDiscordBindingChangeAfterCommit } from "./homeDiscordBindingChange";

const DAY_MS = 24 * 60 * 60 * 1_000;
const SHARED_ROUTE_TOMBSTONE_RETENTION_MS_V1 = 7 * DAY_MS;

export type PluginWebhookAccountDeletionCleanupResultV1 = Readonly<{
    deliveriesDeleted: number;
    operationsDeleted: number;
    accountEndpointsDeleted: number;
    accountRoutesDeleted: number;
    sharedEndpointsScrubbed: number;
}>;

/**
 * Transaction-local Webhooks domain hook for physical Account deletion. The
 * eventual Account-deletion owner must invoke this in the same transaction,
 * before deleting the Account row; this module is not an Account coordinator.
 */
export async function cleanupPluginWebhooksForAccountDeletionTxV1(
    tx: Tx,
    params: Readonly<{ accountId: string; now?: Date }>,
): Promise<PluginWebhookAccountDeletionCleanupResultV1> {
    const now = params.now ?? new Date();
    await acquireAccountSessionOwnerMetadataFenceInTx(tx, params.accountId, "exclusive");

    const endpoints = await tx.pluginWebhookEndpoint.findMany({
        where: { accountId: params.accountId },
        select: {
            id: true,
            routeId: true,
            routingKind: true,
            providerInstallationId: true,
            setupKind: true,
        },
    });
    const accountEndpoints = endpoints.filter((endpoint) => endpoint.routingKind === "accountEndpoint");
    const sharedEndpoints = endpoints.filter((endpoint) => endpoint.routingKind === "providerInstallation");
    if (accountEndpoints.length + sharedEndpoints.length !== endpoints.length) {
        throw new Error("Plugin webhook Account deletion found an unknown endpoint routing kind");
    }

    const deliveriesDeleted = (await tx.pluginWebhookDelivery.deleteMany({
        where: { accountId: params.accountId },
    })).count;
    const operationsDeleted = (await tx.pluginWebhookEndpointOperation.deleteMany({
        where: { accountId: params.accountId },
    })).count;

    const accountEndpointIds = accountEndpoints.map((endpoint) => endpoint.id);
    let accountEndpointsDeleted = 0;
    for (const chunk of portableQueryChunks({ values: accountEndpointIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        accountEndpointsDeleted += (await tx.pluginWebhookEndpoint.deleteMany({
            where: {
                id: { in: [...chunk] },
                accountId: params.accountId,
                routingKind: "accountEndpoint",
            },
        })).count;
    }
    if (accountEndpointsDeleted !== accountEndpointIds.length) {
        throw new Error("Plugin webhook Account endpoint cleanup lost endpoint currentness");
    }

    const releasedSharedEndpointIds = sharedEndpoints.filter((endpoint) => endpoint.providerInstallationId === null).map((endpoint) => endpoint.id);
    if (releasedSharedEndpointIds.length > 0) {
        let releasedCount = 0;
        for (const chunk of portableQueryChunks({ values: releasedSharedEndpointIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            releasedCount += (await tx.pluginWebhookEndpoint.deleteMany({
                where: { id: { in: [...chunk] }, accountId: params.accountId, providerInstallationId: null },
            })).count;
        }
        if (releasedCount !== releasedSharedEndpointIds.length) {
            throw new Error("Plugin webhook released endpoint cleanup lost endpoint currentness");
        }
    }

    const sharedEndpointIds = sharedEndpoints.filter((endpoint) => endpoint.providerInstallationId !== null).map((endpoint) => endpoint.id);
    let sharedEndpointsScrubbed = 0;
    for (const chunk of portableQueryChunks({ values: sharedEndpointIds, bindingsPerValue: 1, fixedBindings: 30 })) {
        sharedEndpointsScrubbed += (await tx.pluginWebhookEndpoint.updateMany({
            where: {
                id: { in: [...chunk] },
                accountId: params.accountId,
                routingKind: "providerInstallation",
                providerInstallationId: { not: null },
            },
            data: {
                accountId: null,
                pluginId: null,
                webhookContributionId: null,
                handlerActionId: null,
                sourceInstanceId: null,
                ensureIdempotencyKey: null,
                ensureRequestFingerprint: null,
                setupKind: null,
                routingPolicy: getActivePrismaRuntime().DbNull,
                brokerEventPermissions: getActivePrismaRuntime().DbNull,
                enabled: false,
                revision: { increment: 1 },
                revokedAt: null,
                releasedAt: now,
                tombstoneExpiresAt: new Date(now.getTime() + SHARED_ROUTE_TOMBSTONE_RETENTION_MS_V1),
                providerConfirmedAt: null,
                targetIntentEpoch: null,
                targetMachineId: null,
                targetMachineInstallationId: null,
                targetMaterializationId: null,
                targetPluginVersion: null,
                previousTargetMachineId: null,
                previousTargetMachineInstallationId: null,
                previousTargetMaterializationId: null,
                previousTargetPluginVersion: null,
            },
        })).count;
    }
    if (sharedEndpointsScrubbed !== sharedEndpointIds.length) {
        throw new Error("Plugin webhook shared endpoint cleanup lost endpoint currentness");
    }
    publishHomeDiscordBindingChangeAfterCommit(tx, sharedEndpoints.map(endpoint => endpoint.setupKind));

    const accountRouteIds = [...new Set(accountEndpoints.map((endpoint) => endpoint.routeId))];
    let accountRouteCredentialPointersCleared = 0;
    for (const chunk of portableQueryChunks({ values: accountRouteIds, bindingsPerValue: 1, fixedBindings: 5 })) {
        accountRouteCredentialPointersCleared += (await tx.pluginWebhookRoute.updateMany({
            where: {
                id: { in: [...chunk] },
                routingKind: "accountEndpoint",
                endpoints: { none: {} },
            },
            data: {
                currentCredentialId: null,
                previousCredentialId: null,
            },
        })).count;
    }
    if (accountRouteCredentialPointersCleared !== accountRouteIds.length) {
        throw new Error("Plugin webhook Account route cleanup lost credential-pointer currentness");
    }
    let accountRoutesDeleted = 0;
    for (const chunk of portableQueryChunks({ values: accountRouteIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        accountRoutesDeleted += (await tx.pluginWebhookRoute.deleteMany({
            where: {
                id: { in: [...chunk] },
                routingKind: "accountEndpoint",
                endpoints: { none: {} },
            },
        })).count;
    }
    if (accountRoutesDeleted !== accountRouteIds.length) {
        throw new Error("Plugin webhook Account route cleanup found retained route custody");
    }

    return {
        deliveriesDeleted,
        operationsDeleted,
        accountEndpointsDeleted,
        accountRoutesDeleted,
        sharedEndpointsScrubbed,
    };
}

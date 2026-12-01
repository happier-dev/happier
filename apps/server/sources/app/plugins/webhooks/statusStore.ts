import { PluginWebhookAccountStatusResultV1Schema, PluginWebhookAutomationAdmissionUnresolvedV1Schema, type PluginWebhookAccountStatusRequestV1, type PluginWebhookAccountStatusResultV1 } from '@happier-dev/protocol/plugins/webhooks/statusV1';

import { resolveCurrentClaimablePluginMachineMaterializationsTx } from "@/app/plugins/availability/operations";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";
import { readHomeConfigEnv } from "@/app/home/settings/homeSettings";
import { inReadSnapshot } from "@/storage/inTx";

import { ageOverduePluginWebhookDeliveriesV1, recoverExpiredPluginWebhookClaimsV1 } from "./claimStore";
import { projectPluginWebhookEndpointReadinessV1 } from "./endpointReadiness";
import { formatPluginWebhookEndpointPublicUrlV1 } from "./endpointStore";

export async function readPluginWebhookAccountStatusV1(params: Readonly<{
    accountId: string;
    input: PluginWebhookAccountStatusRequestV1;
    now?: Date;
}>): Promise<PluginWebhookAccountStatusResultV1> {
    const input = params.input;
    const now = params.now ?? new Date();
    const serverIdentityId = await getOrCreateServerIdentityId(process.env);
    const publicBaseUrl = resolveConfiguredPublicServerUrl(await readHomeConfigEnv());
    if (!publicBaseUrl) throw new Error("Plugin webhook public URL is unavailable");
    // Deadlines are decided at read time: this Account's lapsed leases get the one
    // lapsed-lease transition and its past-deadline queued work is dead-lettered before
    // anything is counted, so no background pass has to run first.
    const batchSize = 500;
    for (;;) {
        const recovered = await recoverExpiredPluginWebhookClaimsV1({ accountId: params.accountId, batchSize, now });
        if (recovered.requeued + recovered.deadLettered < batchSize) break;
    }
    for (;;) {
        const aged = await ageOverduePluginWebhookDeliveriesV1({ accountId: params.accountId, batchSize, now });
        if (aged.deadLettered < batchSize) break;
    }
    return await inReadSnapshot(async (tx) => {
        const rows = await tx.pluginWebhookEndpoint.findMany({
            where: {
                accountId: params.accountId,
                ...(input.endpointCursor ? { id: { gt: input.endpointCursor } } : {}),
            },
            orderBy: { id: "asc" },
            take: input.pageSize + 1,
            select: {
                id: true,
                revision: true,
                pluginId: true,
                webhookContributionId: true,
                sourceInstanceId: true,
                routingKind: true,
                enabled: true,
                revokedAt: true,
                providerConfirmedAt: true,
                setupKind: true,
                createdAt: true,
                targetMachineId: true,
                targetMachineInstallationId: true,
                targetMaterializationId: true,
                targetPluginVersion: true,
                route: {
                    select: {
                        opaqueRouteId: true,
                        enabled: true,
                        revokedAt: true,
                        previousCredential: {
                            select: { credentialVersionId: true, acceptUntil: true },
                        },
                    },
                },
            },
        });
        const page = rows.slice(0, input.pageSize);
        const endpointIds = page.map((row) => row.id);
        const counts = endpointIds.length === 0 ? [] : await tx.pluginWebhookDelivery.groupBy({
            by: ["endpointId", "state", "attemptCount"],
            where: { accountId: params.accountId, endpointId: { in: endpointIds } },
            _count: { _all: true },
            _min: { receivedAt: true },
        });
        const transferCounts = endpointIds.length === 0 ? [] : await tx.pluginWebhookDelivery.groupBy({
            by: [
                "endpointId",
                "targetMachineId",
                "targetMachineInstallationId",
                "targetMaterializationId",
                "targetPluginId",
                "targetPluginVersion",
            ],
            where: {
                accountId: params.accountId,
                endpointId: { in: endpointIds },
                state: { in: ["queued", "dead_letter"] },
                payloadBytes: { gt: 0n },
            },
            _count: { _all: true },
        });
        const configuredEndpoints = page.flatMap((row) => {
            if (
                row.pluginId === null
                || row.webhookContributionId === null
                || row.sourceInstanceId === null
                || row.targetMachineId === null
                || row.targetMachineInstallationId === null
                || row.targetMaterializationId === null
                || row.targetPluginVersion === null
                || (row.routingKind !== "accountEndpoint" && row.routingKind !== "providerInstallation")
            ) return [];
            return [{
                ...row,
                pluginId: row.pluginId,
                webhookContributionId: row.webhookContributionId,
                sourceInstanceId: row.sourceInstanceId,
                routingKind: row.routingKind,
                target: {
                    machineId: row.targetMachineId,
                    machineInstallationId: row.targetMachineInstallationId,
                    materializationId: row.targetMaterializationId,
                    pluginId: row.pluginId,
                    version: row.targetPluginVersion,
                },
            }];
        });
        const current = await resolveCurrentClaimablePluginMachineMaterializationsTx({
            tx,
            accountId: params.accountId,
            serverIdentityId,
            requiredMachineOperationCapability: "pluginWebhookClaim",
            targets: configuredEndpoints.map(({ target }) => target),
        });
        const targetKey = ({ machineId, machineInstallationId, materializationId, pluginId, version }:
            (typeof configuredEndpoints)[number]["target"]) =>
            JSON.stringify([machineId, machineInstallationId, materializationId, pluginId, version]);
        const currentKeys = new Set(current.map(targetKey));
        const endpoints: PluginWebhookAccountStatusResultV1["endpoints"] = [];
        for (const row of configuredEndpoints) {
            const targetStatus = currentKeys.has(targetKey(row.target)) ? "current" : "unavailable";
            const endpointCounts = counts.filter((count) => count.endpointId === row.id);
            const oldest = endpointCounts
                .filter((count) => count.state === "queued" || count.state === "claimed")
                .map((count) => count._min.receivedAt?.getTime() ?? null)
                .filter((value): value is number => value !== null)
                .sort((left, right) => left - right)[0] ?? null;
            const count = (state: string, predicate: (attemptCount: number) => boolean = () => true) => endpointCounts
                .filter((item) => item.state === state && predicate(item.attemptCount))
                .reduce((total, item) => total + item._count._all, 0);
            // Every movable row frozen away from where this endpoint now
            // delivers, aggregated across however many times the target moved.
            // `delivery.movePending` moves all of them, so counting only the
            // immediately prior target would under-report the offered work.
            const eligibleTransferCount = transferCounts
                .filter((item) => (
                    item.endpointId === row.id
                    && !(
                        item.targetMachineId === row.targetMachineId
                        && item.targetMachineInstallationId === row.targetMachineInstallationId
                        && item.targetMaterializationId === row.targetMaterializationId
                        && item.targetPluginId === row.pluginId
                        && item.targetPluginVersion === row.targetPluginVersion
                    )
                ))
                .reduce((total, item) => total + item._count._all, 0);
            endpoints.push({
                webhookEndpointId: row.id,
                revision: row.revision,
                contribution: { pluginId: row.pluginId, localId: row.webhookContributionId },
                targetMaterialization: {
                    machineId: row.target.machineId,
                    materializationId: row.target.materializationId,
                    pluginId: row.pluginId,
                },
                sourceInstanceId: row.sourceInstanceId,
                routing: row.routingKind,
                readiness: projectPluginWebhookEndpointReadinessV1({
                    endpointEnabled: row.enabled,
                    endpointRevokedAt: row.revokedAt,
                    routeEnabled: row.route.enabled,
                    routeRevokedAt: row.route.revokedAt,
                    targetStatus,
                    providerConfirmedAt: row.providerConfirmedAt,
                    oneTimeCredentialDisclosureLost: false,
                    receiptOnly: row.setupKind === "capabilityUrlV1",
                }),
                targetStatus,
                publicUrl: formatPluginWebhookEndpointPublicUrlV1(publicBaseUrl, row.route.opaqueRouteId),
                createdAt: row.createdAt.getTime(),
                ...(row.revokedAt ? { revokedAt: row.revokedAt.getTime() } : {}),
                queue: {
                    queued: count("queued", (attempts) => attempts === 0),
                    retrying: count("queued", (attempts) => attempts > 0),
                    claimed: count("claimed"),
                    deadLetter: count("dead_letter"),
                    oldestPendingAtMs: oldest,
                },
                ...(eligibleTransferCount > 0 ? {
                    pendingTargetTransfer: { eligibleDeliveryCount: eligibleTransferCount },
                } : {}),
                // `acceptUntil` is authoritative at verification; a lapsed previous credential is
                // shown as gone even before the hourly retention pass retires its row.
                ...(row.routingKind === "accountEndpoint" && row.route.previousCredential?.acceptUntil
                    && row.route.previousCredential.acceptUntil.getTime() > now.getTime() ? {
                    credentialRotation: {
                        previousCredentialVersionId: row.route.previousCredential.credentialVersionId,
                        previousAcceptUntilMs: row.route.previousCredential.acceptUntil.getTime(),
                    },
                } : {}),
            });
        }
        const deadLetters = input.deadLetterPageSize === 0 ? [] : await tx.pluginWebhookDelivery.findMany({
            where: { accountId: params.accountId, state: "dead_letter", deadLetteredAt: { not: null } },
            orderBy: [{ deadLetteredAt: "desc" }, { id: "asc" }],
            take: input.deadLetterPageSize,
            select: {
                id: true,
                endpointId: true,
                revision: true,
                deliveryIdentityDigest: true,
                lastErrorCode: true,
                automationAdmissionUnresolved: true,
                attemptCount: true,
                replayCount: true,
                receivedAt: true,
                deadLetteredAt: true,
                targetMachineId: true,
                targetMaterializationId: true,
                targetPluginId: true,
            },
        });
        return PluginWebhookAccountStatusResultV1Schema.parse({
            endpoints,
            nextEndpointCursor: rows.length > input.pageSize ? page.at(-1)?.id ?? null : null,
            deadLetters: deadLetters.flatMap((row) => row.deadLetteredAt ? [{
                deliveryId: row.id,
                webhookEndpointId: row.endpointId,
                revision: row.revision,
                deliveryIdentityDigestPrefix: row.deliveryIdentityDigest.slice(0, 12),
                errorCode: row.lastErrorCode,
                attemptCount: row.attemptCount,
                replayCount: row.replayCount,
                receivedAtMs: row.receivedAt.getTime(),
                deadLetteredAtMs: row.deadLetteredAt.getTime(),
                targetMaterialization: {
                    machineId: row.targetMachineId,
                    materializationId: row.targetMaterializationId,
                    pluginId: row.targetPluginId,
                },
                automationAdmissionUnresolved: row.automationAdmissionUnresolved === null
                    ? null
                    : PluginWebhookAutomationAdmissionUnresolvedV1Schema.parse(row.automationAdmissionUnresolved),
            }] : []),
        });
    });
}

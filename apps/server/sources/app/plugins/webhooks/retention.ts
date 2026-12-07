import { ExecutionTargetV1Schema } from "@happier-dev/protocol/machines/managed/managedIntentV1";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { resolveCurrentClaimablePluginMachineMaterializationTx } from "@/app/plugins/availability/claimableMaterializations";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { isWorkerLeaseActive } from "@/app/workers/workerLeaseContract";

import { markPluginWebhookAccountChangedInTxV1 } from "./accountChange";
import { PLUGIN_WEBHOOK_MAX_QUEUED_AGE_MS_V1 } from "./policy";

const DAY_MS = 24 * 60 * 60 * 1_000;
const DISCARDED_METADATA_RETENTION_MS_V1 = 30 * DAY_MS;
const DEFAULT_RETENTION_BATCH_SIZE_V1 = 100;
const MAX_RETENTION_BATCH_SIZE_V1 = 500;
const MAX_REPLAY_COUNT_V1 = 10;

function expiredDetachedSharedTombstoneWhereV1(now: Date, ids?: readonly string[]) {
    return {
        ...(ids ? { id: { in: [...ids] } } : {}),
        accountId: null,
        routingKind: "providerInstallation",
        providerInstallationId: { not: null },
        pluginId: null,
        webhookContributionId: null,
        handlerActionId: null,
        sourceInstanceId: null,
        ensureIdempotencyKey: null,
        ensureRequestFingerprint: null,
        setupKind: null,
        enabled: false,
        revokedAt: null,
        releasedAt: { not: null },
        tombstoneExpiresAt: { lte: now },
        targetMachineId: null,
        targetMachineInstallationId: null,
        targetMaterializationId: null,
        targetPluginVersion: null,
        previousTargetMachineId: null,
        previousTargetMachineInstallationId: null,
        previousTargetMaterializationId: null,
        previousTargetPluginVersion: null,
    };
}

export async function replayPluginWebhookDeliveryV1(params: Readonly<{
    accountId: string;
    deliveryId: string;
    expectedRevision: number;
    now?: Date;
}>): Promise<
    | Readonly<{ kind: "requeued"; revision: number }>
    | Readonly<{ kind: "revisionConflict" | "unavailable" | "replayLimit" }>
> {
    const now = params.now ?? new Date();
    const serverIdentityId = await getOrCreateServerIdentityId(process.env);
    return await inTx(async (tx) => {
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
        if (fence.status !== "ready") return { kind: "unavailable" };
        const current = await tx.pluginWebhookDelivery.findUnique({
            where: { id: params.deliveryId },
            select: {
                accountId: true,
                revision: true,
                state: true,
                replayCount: true,
                payloadBytes: true,
                payloadPurgeAt: true,
                leaseId: true,
                targetMachineId: true,
                targetMachineInstallationId: true,
                targetMaterializationId: true,
                targetPluginId: true,
                targetPluginVersion: true,
            },
        });
        if (
            !current
            || current.accountId !== params.accountId
            || current.state !== "dead_letter"
            || current.payloadBytes <= 0n
            || current.payloadPurgeAt === null
            || current.payloadPurgeAt.getTime() <= now.getTime()
            || current.leaseId !== null
        ) {
            return { kind: "unavailable" };
        }
        if (current.revision !== params.expectedRevision) return { kind: "revisionConflict" };
        if (current.replayCount >= MAX_REPLAY_COUNT_V1) return { kind: "replayLimit" };
        if (!current.targetMachineId || !current.targetMachineInstallationId || !current.targetMaterializationId) {
            return { kind: "unavailable" };
        }
        const target = await resolveCurrentClaimablePluginMachineMaterializationTx({
            tx,
            accountId: params.accountId,
            serverIdentityId,
            machineId: current.targetMachineId,
            machineInstallationId: current.targetMachineInstallationId,
            materializationId: current.targetMaterializationId,
            pluginId: current.targetPluginId,
            version: current.targetPluginVersion,
            requiredMachineOperationCapability: "pluginWebhookClaim",
        });
        if (target.kind !== "current") return { kind: "unavailable" };
        const updated = await tx.pluginWebhookDelivery.updateMany({
            where: {
                id: params.deliveryId,
                accountId: params.accountId,
                revision: params.expectedRevision,
                state: "dead_letter",
                replayCount: current.replayCount,
                payloadBytes: { gt: 0n },
                payloadPurgeAt: { gt: now },
                leaseId: null,
            },
            data: {
                state: "queued",
                attemptCount: 0,
                replayCount: { increment: 1 },
                nextAttemptAt: now,
                offlineSinceAt: null,
                lastErrorCode: null,
                automationAdmissionUnresolved: getActivePrismaRuntime().DbNull,
                terminalDisposition: null,
                deadLetteredAt: null,
                payloadPurgeAt: null,
                metadataDeleteAt: new Date(now.getTime() + PLUGIN_WEBHOOK_MAX_QUEUED_AGE_MS_V1),
                revision: { increment: 1 },
            },
        });
        if (updated.count !== 1) return { kind: "revisionConflict" };
        await markPluginWebhookAccountChangedInTxV1(tx, {
            accountId: params.accountId,
            pluginId: current.targetPluginId,
        });
        return { kind: "requeued", revision: params.expectedRevision + 1 };
    });
}

export async function discardPluginWebhookDeliveryV1(params: Readonly<{
    accountId: string;
    deliveryId: string;
    expectedRevision: number;
    discardedByUserId: string;
    reasonCode: string;
    now?: Date;
}>): Promise<
    | Readonly<{ kind: "discarded"; revision: number }>
    | Readonly<{ kind: "leaseActive" | "revisionConflict" | "unavailable"; currentRevision?: number }>
> {
    const now = params.now ?? new Date();
    return await inTx(async (tx) => {
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
        if (fence.status !== "ready") return { kind: "unavailable" };

        const current = await tx.pluginWebhookDelivery.findUnique({
            where: { id: params.deliveryId },
            select: {
                accountId: true, revision: true, state: true, leaseExpiresAt: true, targetPluginId: true,
                executionTarget: true, targetMachineId: true,
            },
        });
        if (!current || current.accountId !== params.accountId) return { kind: "unavailable" };
        if (current.revision !== params.expectedRevision) {
            return { kind: "revisionConflict", currentRevision: current.revision };
        }
        if (
            current.state === "claimed"
            && isWorkerLeaseActive(current.leaseExpiresAt, now)
        ) {
            return { kind: "leaseActive", currentRevision: current.revision };
        }
        if (current.state === "succeeded" || current.state === "discarded") {
            return { kind: "unavailable" };
        }

        const updated = await tx.pluginWebhookDelivery.updateMany({
            where: { id: params.deliveryId, accountId: params.accountId, revision: params.expectedRevision },
            data: {
                state: "discarded",
                payload: getActivePrismaRuntime().DbNull,
                payloadBytes: 0n,
                revision: { increment: 1 },
                leaseId: null,
                claimedByMachineId: null,
                claimedByMachineInstallationId: null,
                firstClaimAt: null,
                executionStartedAt: null,
                leaseExpiresAt: null,
                lastErrorCode: null,
                automationAdmissionUnresolved: getActivePrismaRuntime().DbNull,
                terminalDisposition: "discarded",
                discardedAt: now,
                discardedByUserId: params.discardedByUserId,
                discardReasonCode: params.reasonCode,
                payloadPurgeAt: null,
                metadataDeleteAt: new Date(now.getTime() + DISCARDED_METADATA_RETENTION_MS_V1),
            },
        });
        if (updated.count !== 1) {
            const raced = await tx.pluginWebhookDelivery.findUnique({
                where: { id: params.deliveryId },
                select: { accountId: true, revision: true },
            });
            return raced?.accountId === params.accountId
                ? { kind: "revisionConflict", currentRevision: raced.revision }
                : { kind: "unavailable" };
        }
        await markPluginWebhookAccountChangedInTxV1(tx, {
            accountId: params.accountId,
            pluginId: current.targetPluginId,
        });
        if (current.state === "queued" && current.targetMachineId === null && current.executionTarget !== null) {
            const target = ExecutionTargetV1Schema.safeParse(current.executionTarget);
            if (target.success && target.data.kind === "managedPreset") {
                const { publishManagedPresetAcquisitionWakeInTx, resolveManagedPresetWakeControllerInTx } =
                    await import("@/app/machines/managed/managedWake");
                const controller = await resolveManagedPresetWakeControllerInTx(tx, {
                    accountId: params.accountId, target: target.data,
                });
                if (controller) await publishManagedPresetAcquisitionWakeInTx(tx, {
                    homeId: target.data.homeId, presetId: target.data.presetId, controller,
                });
            }
        }
        return { kind: "discarded", revision: params.expectedRevision + 1 };
    });
}

export async function purgeExpiredPluginWebhookDeliveriesV1(params: Readonly<{
    now?: Date;
    batchSize?: number;
}>): Promise<Readonly<{
    payloadsPurged: number;
    metadataDeleted: number;
    tombstonesDeleted: number;
}>> {
    const now = params.now ?? new Date();
    const batchSize = params.batchSize ?? DEFAULT_RETENTION_BATCH_SIZE_V1;
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_RETENTION_BATCH_SIZE_V1) {
        throw new TypeError("Plugin webhook retention batch size must be an integer from 1 through 500");
    }

    const expiredPayload = { state: "dead_letter", payloadBytes: { gt: 0n }, payloadPurgeAt: { lte: now } };
    const expiredMetadata = { state: { in: ["succeeded", "dead_letter", "discarded"] }, payloadBytes: 0n, metadataDeleteAt: { lte: now } };
    const candidates = await inReadSnapshot(async (tx) => {
        const expiredPayloadRows = await tx.pluginWebhookDelivery.findMany({
            where: expiredPayload,
            orderBy: [{ payloadPurgeAt: "asc" }, { id: "asc" }],
            take: batchSize,
            select: { id: true, accountId: true },
        });
        const expiredMetadataRows = await tx.pluginWebhookDelivery.findMany({
            where: expiredMetadata,
            orderBy: [{ metadataDeleteAt: "asc" }, { id: "asc" }],
            take: batchSize,
            select: { id: true, accountId: true },
        });
        // The detached row is a closed replay-isolation tombstone, not a generic orphan.
        // It has no Account left to fence, so the exact persisted shape is its currentness guard.
        const expiredTombstones = await tx.pluginWebhookEndpoint.findMany({
            where: expiredDetachedSharedTombstoneWhereV1(now),
            orderBy: [{ tombstoneExpiresAt: "asc" }, { id: "asc" }],
            take: batchSize,
            select: { id: true },
        });
        return { expiredPayloadRows, expiredMetadataRows, expiredTombstones };
    });

    const byAccount = new Map<string, { payloadIds: string[]; metadataIds: string[] }>();
    for (const [kind, rows] of [["payloadIds", candidates.expiredPayloadRows], ["metadataIds", candidates.expiredMetadataRows]] as const) {
        for (const { id, accountId } of rows) {
            const account = byAccount.get(accountId) ?? { payloadIds: [], metadataIds: [] };
            account[kind].push(id);
            byAccount.set(accountId, account);
        }
    }

    let payloadsPurged = 0;
    let metadataDeleted = 0;
    for (const [accountId, { payloadIds, metadataIds }] of [...byAccount.entries()].sort(([left], [right]) => left.localeCompare(right))) {
        const accountResult = await inTx(async (tx) => {
            const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, "content");
            if (fence.status !== "ready") return { payloadsPurged: 0, metadataDeleted: 0 };

            // Recheck the ordered candidates in the same writer that applies
            // them. Only plugins with rows still eligible in this attempt
            // receive a change. The two sets stay separate so payload purge
            // cannot make another row eligible for deletion in this batch.
            const payloadWhere = { ...expiredPayload, accountId, id: { in: payloadIds } };
            const metadataWhere = { ...expiredMetadata, accountId, id: { in: metadataIds } };
            const payloadRows = payloadIds.length === 0 ? [] : await tx.pluginWebhookDelivery.findMany({
                where: payloadWhere,
                select: { targetPluginId: true },
                distinct: ["targetPluginId"],
            });
            const metadataRows = metadataIds.length === 0 ? [] : await tx.pluginWebhookDelivery.findMany({
                where: metadataWhere,
                select: { targetPluginId: true },
                distinct: ["targetPluginId"],
            });
            const payloadsPurged = payloadRows.length === 0 ? 0 : (await tx.pluginWebhookDelivery.updateMany({
                where: payloadWhere,
                data: {
                    payload: getActivePrismaRuntime().DbNull,
                    payloadBytes: 0n,
                    payloadPurgeAt: null,
                    revision: { increment: 1 },
                },
            })).count;
            const metadataDeleted = metadataRows.length === 0 ? 0 : (await tx.pluginWebhookDelivery.deleteMany({
                where: metadataWhere,
            })).count;

            const changedPlugins = new Set([...payloadRows, ...metadataRows].map(row => row.targetPluginId));
            for (const pluginId of [...changedPlugins].sort((left, right) => left.localeCompare(right))) {
                await markPluginWebhookAccountChangedInTxV1(tx, { accountId, pluginId });
            }
            return { payloadsPurged, metadataDeleted };
        });
        payloadsPurged += accountResult.payloadsPurged;
        metadataDeleted += accountResult.metadataDeleted;
    }
    const tombstoneIds = candidates.expiredTombstones.map((tombstone) => tombstone.id);
    const tombstonesDeleted = tombstoneIds.length === 0
        ? 0
        : (await inTx(async (tx) => (await tx.pluginWebhookEndpoint.deleteMany({
            where: expiredDetachedSharedTombstoneWhereV1(now, tombstoneIds),
        })).count));
    return { payloadsPurged, metadataDeleted, tombstonesDeleted };
}

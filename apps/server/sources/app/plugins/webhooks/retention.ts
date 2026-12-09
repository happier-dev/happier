import { buildPluginDomainAccountChangeEntityId } from "@happier-dev/protocol/changes/pluginDomain";
import { ExecutionTargetV1Schema } from "@happier-dev/protocol/machines/managed/managedIntentV1";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { resolveCurrentClaimablePluginMachineMaterializationTx } from "@/app/plugins/availability/claimableMaterializations";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { getDbProviderFromEnv, resolveDbSqlDialect } from "@/config/databaseProvider";
import { afterTx, inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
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
    const sortedAccounts = [...byAccount.entries()].sort(([left], [right]) => left.localeCompare(right));
    const ACCOUNT_RETENTION_TX_CHUNK_SIZE = 250;

    for (let offset = 0; offset < sortedAccounts.length; offset += ACCOUNT_RETENTION_TX_CHUNK_SIZE) {
        const accountChunk = sortedAccounts.slice(offset, offset + ACCOUNT_RETENTION_TX_CHUNK_SIZE);
        const chunkResult = await inTx(async (tx) => {
            const readyAccountIds = await resolveReadyRetentionAccountIdsInTx(
                tx,
                accountChunk.map(([accountId]) => accountId),
            );
            if (readyAccountIds.size === 0) return { payloadsPurged: 0, metadataDeleted: 0 };

            const readyPayloadIds: string[] = [];
            const readyMetadataIds: string[] = [];
            for (const [accountId, { payloadIds, metadataIds }] of accountChunk) {
                if (!readyAccountIds.has(accountId)) continue;
                readyPayloadIds.push(...payloadIds);
                readyMetadataIds.push(...metadataIds);
            }

            // Recheck the ordered candidates in the same writer that applies
            // them. Only plugins with rows still eligible in this attempt
            // receive a change. The two sets stay separate so payload purge
            // cannot make another row eligible for deletion in this batch.
            const changedPluginsByAccount = new Map<string, Set<string>>();
            const recordChangedPlugin = (accountId: string, pluginId: string) => {
                let plugins = changedPluginsByAccount.get(accountId);
                if (!plugins) {
                    plugins = new Set();
                    changedPluginsByAccount.set(accountId, plugins);
                }
                plugins.add(pluginId);
            };

            let chunkPayloadsPurged = 0;
            for (const ids of portableQueryChunks({ values: readyPayloadIds, bindingsPerValue: 1, fixedBindings: 10 })) {
                const payloadWhere = { ...expiredPayload, id: { in: [...ids] } };
                const eligible = await tx.pluginWebhookDelivery.findMany({
                    where: payloadWhere,
                    select: { accountId: true, targetPluginId: true },
                    distinct: ["accountId", "targetPluginId"],
                });
                if (eligible.length === 0) continue;
                for (const row of eligible) recordChangedPlugin(row.accountId, row.targetPluginId);
                chunkPayloadsPurged += (await tx.pluginWebhookDelivery.updateMany({
                    where: payloadWhere,
                    data: {
                        payload: getActivePrismaRuntime().DbNull,
                        payloadBytes: 0n,
                        payloadPurgeAt: null,
                        revision: { increment: 1 },
                    },
                })).count;
            }

            let chunkMetadataDeleted = 0;
            for (const ids of portableQueryChunks({ values: readyMetadataIds, bindingsPerValue: 1, fixedBindings: 10 })) {
                const metadataWhere = { ...expiredMetadata, id: { in: [...ids] } };
                const eligible = await tx.pluginWebhookDelivery.findMany({
                    where: metadataWhere,
                    select: { accountId: true, targetPluginId: true },
                    distinct: ["accountId", "targetPluginId"],
                });
                if (eligible.length === 0) continue;
                for (const row of eligible) recordChangedPlugin(row.accountId, row.targetPluginId);
                chunkMetadataDeleted += (await tx.pluginWebhookDelivery.deleteMany({
                    where: metadataWhere,
                })).count;
            }

            await publishWebhookRetentionAccountChangesInTx(tx, changedPluginsByAccount);
            return { payloadsPurged: chunkPayloadsPurged, metadataDeleted: chunkMetadataDeleted };
        });
        payloadsPurged += chunkResult.payloadsPurged;
        metadataDeleted += chunkResult.metadataDeleted;
    }

    const tombstoneIds = candidates.expiredTombstones.map((tombstone) => tombstone.id);
    const tombstonesDeleted = tombstoneIds.length === 0
        ? 0
        : await inTx(async (tx) => {
            let deleted = 0;
            for (const ids of portableQueryChunks({ values: tombstoneIds, bindingsPerValue: 1, fixedBindings: 25 })) {
                deleted += (await tx.pluginWebhookEndpoint.deleteMany({
                    where: expiredDetachedSharedTombstoneWhereV1(now, ids),
                })).count;
            }
            return deleted;
        });
    return { payloadsPurged, metadataDeleted, tombstonesDeleted };
}

async function resolveReadyRetentionAccountIdsInTx(
    tx: Tx,
    accountIds: readonly string[],
): Promise<ReadonlySet<string>> {
    if (accountIds.length === 0) return new Set();
    if (accountIds.length === 1) {
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountIds[0]!, "content");
        return fence.status === "ready" ? new Set([accountIds[0]!]) : new Set();
    }

    const [{ deriveAccountEncryptionCurrentnessFromRow }, { acquireAccountSessionOwnerMetadataFencesInTx }] = await Promise.all([
        import("@/app/encryption/accountContentKeyAdmission"),
        import("@/app/encryption/accountSessionOwnerMetadataFence"),
    ]);
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    if (dialect === "sqlite") {
        for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 10 })) {
            await tx.$executeRawUnsafe(
                `UPDATE "Account" SET "settingsVersion" = "settingsVersion" WHERE "id" IN (${ids.map(() => "?").join(", ")})`,
                ...ids,
            );
        }
    } else {
        await acquireAccountSessionOwnerMetadataFencesInTx(tx, accountIds, "content");
    }

    const ready = new Set<string>();
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 10 })) {
        const rows = await tx.account.findMany({
            where: { id: { in: [...ids] } },
            select: {
                id: true,
                publicKey: true,
                seq: true,
                encryptionMode: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
                accountScopedWriteV2At: true,
            },
        });
        for (const row of rows) {
            if (deriveAccountEncryptionCurrentnessFromRow(row).status === "ready") {
                ready.add(row.id);
            }
        }
    }
    return ready;
}

async function publishWebhookRetentionAccountChangesInTx(
    tx: Tx,
    changedPluginsByAccount: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<void> {
    if (changedPluginsByAccount.size === 0) return;

    const entries: Array<{ accountId: string; pluginIds: string[] }> = [];
    let totalChanges = 0;
    for (const accountId of [...changedPluginsByAccount.keys()].sort((left, right) => left.localeCompare(right))) {
        const pluginIds = [...changedPluginsByAccount.get(accountId)!].sort((left, right) => left.localeCompare(right));
        if (pluginIds.length === 0) continue;
        entries.push({ accountId, pluginIds });
        totalChanges += pluginIds.length;
    }
    if (totalChanges === 0) return;

    const supportsBatchAccountChange = typeof (tx as { accountChange?: { deleteMany?: unknown; createMany?: unknown } }).accountChange?.deleteMany === "function"
        && typeof (tx as { accountChange?: { createMany?: unknown } }).accountChange?.createMany === "function"
        && typeof (tx as { account?: { updateMany?: unknown; findMany?: unknown } }).account?.updateMany === "function";

    if (totalChanges === 1 || !supportsBatchAccountChange) {
        for (const { accountId, pluginIds } of entries) {
            for (const pluginId of pluginIds) {
                await markPluginWebhookAccountChangedInTxV1(tx, { accountId, pluginId });
            }
        }
        return;
    }

    const [
        { enqueueAccountChangePublication },
        { eventRouter },
        { buildAccountChangeWakeUpdate },
    ] = await Promise.all([
        import("@/app/changes/markAccountChanged"),
        import("@/app/events/connectionEventRouter"),
        import("@/app/events/eventPayloadBuilders"),
    ]);
    const changedAccountIds = entries.map((entry) => entry.accountId);
    enqueueAccountChangePublication(tx, changedAccountIds, async (transaction) => {
        const changedAt = new Date();
        const accountsByCount = new Map<number, string[]>();
        for (const { accountId, pluginIds } of entries) {
            const count = pluginIds.length;
            let group = accountsByCount.get(count);
            if (!group) {
                group = [];
                accountsByCount.set(count, group);
            }
            group.push(accountId);
        }

        for (const [count, ids] of accountsByCount) {
            for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 10 })) {
                const updated = await transaction.account.updateMany({
                    where: { id: { in: [...chunk] } },
                    data: { seq: { increment: count } },
                });
                if (updated.count !== chunk.length) {
                    throw new Error("purgeExpiredPluginWebhookDeliveriesV1: every changed Account must exist");
                }
            }
        }

        const seqByAccountId = new Map<string, number>();
        for (const chunk of portableQueryChunks({ values: changedAccountIds, bindingsPerValue: 1, fixedBindings: 10 })) {
            const rows = await transaction.account.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true, seq: true },
            });
            for (const row of rows) seqByAccountId.set(row.id, row.seq);
        }

        const identities: Array<{ accountId: string; kind: string; entityId: string }> = [];
        const createRows: Array<{
            accountId: string;
            kind: string;
            entityId: string;
            cursor: number;
            changedAt: Date;
            hint: { pluginDomain: "webhook"; pluginId: string };
        }> = [];
        const wakes: Array<{
            accountId: string;
            fromCursor: number;
            cursor: number;
            entityIds: string[];
            rows: Array<{ cursor: number; kind: "pluginDomain"; entityId: string; changedAt: Date; hint: { pluginDomain: "webhook"; pluginId: string } }>;
        }> = [];

        for (const { accountId, pluginIds } of entries) {
            const finalSeq = seqByAccountId.get(accountId);
            if (finalSeq === undefined) {
                throw new Error("purgeExpiredPluginWebhookDeliveriesV1: failed to read Account cursor");
            }
            let cursor = finalSeq - pluginIds.length;
            const fromCursor = cursor + 1;
            const entityIds: string[] = [];
            const accountRows: Array<{ cursor: number; kind: "pluginDomain"; entityId: string; changedAt: Date; hint: { pluginDomain: "webhook"; pluginId: string } }> = [];
            for (const pluginId of pluginIds) {
                cursor += 1;
                const hint = { pluginDomain: "webhook" as const, pluginId };
                const entityId = buildPluginDomainAccountChangeEntityId(hint);
                identities.push({ accountId, kind: "pluginDomain", entityId });
                createRows.push({ accountId, kind: "pluginDomain", entityId, cursor, changedAt, hint });
                entityIds.push(entityId);
                accountRows.push({ cursor, kind: "pluginDomain", entityId, changedAt, hint });
            }
            wakes.push({ accountId, fromCursor, cursor, entityIds, rows: accountRows });
        }

        for (const chunk of portableQueryChunks({ values: identities, bindingsPerValue: 3, fixedBindings: 10 })) {
            await transaction.accountChange.deleteMany({ where: { OR: [...chunk] } });
        }
        for (const chunk of portableQueryChunks({ values: createRows, bindingsPerValue: 6, fixedBindings: 10 })) {
            await transaction.accountChange.createMany({ data: [...chunk] });
        }

        afterTx(transaction, () => {
            for (const wake of wakes) {
                eventRouter.emitUpdate({
                    userId: wake.accountId,
                    accountChangeFromCursor: wake.fromCursor,
                    accountChangeRows: wake.rows,
                    payload: buildAccountChangeWakeUpdate(wake.cursor, randomKeyNaked(12), {
                        changeKinds: ["pluginDomain"],
                        entityIds: wake.entityIds,
                    }),
                    recipientFilter: { type: "account-stored-content-v3" },
                });
            }
        });
    });
}

import { createHash } from 'node:crypto';
import { LiveActivityRemoteUpdateRequestV1Schema, projectLiveActivityRemoteUpdateForPreview, type LiveActivityRemoteUpdateResponseV1 } from '@happier-dev/protocol/activity/live/remoteUpdates';
import { AttentionPreviewBehaviorSchema } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicy';

import { resolveLiveActivityRemoteTransportConfig } from "@/app/activity/liveActivities/resolveLiveActivityRemoteTransport";
import { sendDirectApnsLiveActivityUpdate } from "@/app/activity/liveActivities/providers/directApnsLiveActivityProvider";
import {
    sendExpoBackgroundWakeLiveActivityUpdates,
    type ExpoBackgroundWakeLiveActivityDeliveryResult,
} from "@/app/activity/liveActivities/providers/expoBackgroundWakeProvider";
import { sendHostedRelayLiveActivityUpdate } from "@/app/activity/liveActivities/providers/hostedRelayLiveActivityProvider";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { parseIntEnv } from "@/config/env";
import { db, getActivePrismaRuntime } from "@/storage/db";
import type { AccountLiveActivityTarget } from "@prisma/client";
import type { Fastify } from "../../types";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";

const DEFAULT_REMOTE_UPDATE_DEDUPE_WINDOW_MS = 30_000;
const MAX_REMOTE_UPDATE_DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;
const DEFAULT_BACKGROUND_WAKE_MIN_INTERVAL_MS = 60_000;
const MAX_BACKGROUND_WAKE_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000;

type CoalescedRemoteUpdateDelivery = Readonly<{
    targetId: string;
    status: "coalesced";
    duplicate: true;
    reason: "duplicate_payload";
}>;

type ThrottledBackgroundWakeDelivery = Readonly<{
    targetId: string;
    status: "throttled";
    throttled: true;
    reason: "background_wake_min_interval";
}>;

function resolveRemoteUpdateDedupeWindowMs(env: NodeJS.ProcessEnv): number {
    return parseIntEnv(
        env.HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATE_DEDUPE_WINDOW_MS,
        DEFAULT_REMOTE_UPDATE_DEDUPE_WINDOW_MS,
        { min: 0, max: MAX_REMOTE_UPDATE_DEDUPE_WINDOW_MS },
    );
}

function resolveBackgroundWakeMinIntervalMs(env: NodeJS.ProcessEnv): number {
    return parseIntEnv(
        env.HAPPIER_LIVE_ACTIVITY_BACKGROUND_WAKE_MIN_INTERVAL_MS,
        DEFAULT_BACKGROUND_WAKE_MIN_INTERVAL_MS,
        { min: 0, max: MAX_BACKGROUND_WAKE_MIN_INTERVAL_MS },
    );
}

const LIVE_ACTIVITY_REMOTE_UPDATE_BASE_SELECT = {
    id: true,
    accountId: true,
    serverId: true,
    sessionId: true,
    activityId: true,
    activityName: true,
    bundleId: true,
    environment: true,
    expoPushToken: true,
    previewCeiling: true,
    lastPushedAt: true,
    lastPayloadHash: true,
} as const;

type LiveActivityRemoteUpdateTarget = Pick<
    AccountLiveActivityTarget,
    keyof typeof LIVE_ACTIVITY_REMOTE_UPDATE_BASE_SELECT
> & Readonly<{
    rawTokenEncrypted?: AccountLiveActivityTarget["rawTokenEncrypted"];
}>;

function shouldCoalesceRemoteUpdate(params: Readonly<{
    target: Pick<AccountLiveActivityTarget, "lastPayloadHash" | "lastPushedAt">;
    snapshotFingerprint: string;
    now: Date;
    dedupeWindowMs: number;
}>): boolean {
    if (params.dedupeWindowMs <= 0) return false;
    if (params.target.lastPayloadHash !== params.snapshotFingerprint) return false;
    if (!params.target.lastPushedAt) return false;

    const ageMs = params.now.getTime() - params.target.lastPushedAt.getTime();
    return ageMs >= 0 && ageMs <= params.dedupeWindowMs;
}

function buildCoalescedDelivery(target: Pick<AccountLiveActivityTarget, "id">): CoalescedRemoteUpdateDelivery {
    return {
        targetId: target.id,
        status: "coalesced",
        duplicate: true,
        reason: "duplicate_payload",
    };
}

function shouldThrottleBackgroundWake(params: Readonly<{
    target: Pick<AccountLiveActivityTarget, "lastPushedAt">;
    now: Date;
    minIntervalMs: number;
}>): boolean {
    if (params.minIntervalMs <= 0) return false;
    if (!params.target.lastPushedAt) return false;

    const ageMs = params.now.getTime() - params.target.lastPushedAt.getTime();
    return ageMs >= 0 && ageMs < params.minIntervalMs;
}

function buildThrottledBackgroundWakeDelivery(target: Pick<AccountLiveActivityTarget, "id">): ThrottledBackgroundWakeDelivery {
    return {
        targetId: target.id,
        status: "throttled",
        throttled: true,
        reason: "background_wake_min_interval",
    };
}

const LIVE_ACTIVITY_DELIVERY_CONCURRENCY = 8;

async function runWithConcurrencyLimit<T>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T) => Promise<void>,
): Promise<void> {
    if (items.length === 0) return;
    let nextIndex = 0;
    const workerCount = Math.min(concurrency, items.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextIndex < items.length) {
            const current = items[nextIndex]!;
            nextIndex += 1;
            await worker(current);
        }
    }));
}

async function recordBackgroundWakeDeliveryResults(params: Readonly<{
    items: readonly Readonly<{
        targetId: string;
        snapshotFingerprint: string;
        now: Date;
        result: ExpoBackgroundWakeLiveActivityDeliveryResult;
    }>[];
}>): Promise<void> {
    const succeededByFingerprint = new Map<string, Readonly<{ now: Date; targetIds: string[] }>>();
    const failedItems: Array<Readonly<{ targetId: string; reason: string }>> = [];

    for (const item of params.items) {
        if (item.result.status === "sent_best_effort") {
            const existing = succeededByFingerprint.get(item.snapshotFingerprint);
            if (existing) existing.targetIds.push(item.targetId);
            else succeededByFingerprint.set(item.snapshotFingerprint, { now: item.now, targetIds: [item.targetId] });
        } else {
            failedItems.push({ targetId: item.targetId, reason: item.result.reason });
        }
    }

    for (const [snapshotFingerprint, group] of succeededByFingerprint.entries()) {
        for (const idChunk of portableQueryChunks({ values: group.targetIds, bindingsPerValue: 1 })) {
            await db.accountLiveActivityTarget.updateMany({
                where: { id: { in: [...idChunk] } },
                data: {
                    lastPushedAt: group.now,
                    lastPayloadHash: snapshotFingerprint,
                    failureCount: 0,
                    lastFailureCode: null,
                    diagnostics: getActivePrismaRuntime().DbNull,
                },
            });
        }
    }

    const failedByReason = new Map<string, string[]>();
    for (const failed of failedItems) {
        const ids = failedByReason.get(failed.reason);
        if (ids) ids.push(failed.targetId);
        else failedByReason.set(failed.reason, [failed.targetId]);
    }

    for (const [reason, targetIds] of failedByReason.entries()) {
        for (const idChunk of portableQueryChunks({ values: targetIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            await db.accountLiveActivityTarget.updateMany({
                where: { id: { in: [...idChunk] } },
                data: {
                    failureCount: { increment: 1 },
                    lastFailureCode: reason,
                    diagnostics: {
                        backgroundWake: {
                            status: "failed",
                            reason,
                        },
                    },
                },
            });
        }
    }
}

export function liveActivityRemoteUpdateRoutes(app: Fastify) {
    app.post("/v1/live-activity-remote-updates", {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const parsed = LiveActivityRemoteUpdateRequestV1Schema.safeParse(request.body);
        if (!parsed.success) {
            return reply.code(400).send({ code: "live_activity_remote_update_invalid" });
        }

        const requestHomeEnv = await readRequestHomeEnv(request);
        const config = resolveLiveActivityRemoteTransportConfig(requestHomeEnv);
        const { mode } = config.modeResolution;
        if (mode === "disabled" || mode === "local_only"
            || (parsed.data.transportMode === "background_wake_best_effort" && mode !== "background_wake_best_effort")) {
            return reply.send({ success: true, deliveries: [] });
        }

        const sourceRequest = parsed.data.transportMode === mode ? parsed.data : { ...parsed.data, transportMode: mode };
        const targets: LiveActivityRemoteUpdateTarget[] = await db.accountLiveActivityTarget.findMany({
            where: {
                accountId: request.userId,
                serverId: sourceRequest.activityKey.serverId,
                sessionId: sourceRequest.activityKey.sessionId,
                activityName: sourceRequest.activityKey.activityName,
                transportMode: mode,
                endedAt: null,
            },
            select: {
                ...LIVE_ACTIVITY_REMOTE_UPDATE_BASE_SELECT,
                ...(mode !== "background_wake_best_effort" ? { rawTokenEncrypted: true } : {}),
            },
        });
        const deliveriesByIndex: Array<LiveActivityRemoteUpdateResponseV1["deliveries"][number] | undefined> = new Array(targets.length);
        const dedupeWindowMs = resolveRemoteUpdateDedupeWindowMs(requestHomeEnv);
        const backgroundWakeMinIntervalMs = resolveBackgroundWakeMinIntervalMs(requestHomeEnv);
        const updatesByCeiling = new Map<string, typeof sourceRequest>();
        const pendingBackgroundWakes: Array<Readonly<{
            index: number;
            target: LiveActivityRemoteUpdateTarget;
            expoPushToken: string;
            updateRequest: typeof sourceRequest;
            now: Date;
        }>> = [];
        const pendingConcurrentTasks: Array<() => Promise<void>> = [];

        for (let index = 0; index < targets.length; index += 1) {
            const target = targets[index]!;
            const ceiling = AttentionPreviewBehaviorSchema.safeParse(target.previewCeiling).data ?? 'status_only';
            let updateRequest = updatesByCeiling.get(ceiling);
            if (!updateRequest) {
                const projected = projectLiveActivityRemoteUpdateForPreview(sourceRequest, ceiling);
                updateRequest = projected;
                if (projected !== sourceRequest) {
                    updateRequest = {
                        ...projected,
                        snapshotFingerprint: createHash('sha256')
                            .update(JSON.stringify([ceiling, sourceRequest.snapshotFingerprint]))
                            .digest('hex'),
                    };
                }
                updatesByCeiling.set(ceiling, updateRequest);
            }
            if (mode === "direct_apns") {
                const now = new Date();
                if (shouldCoalesceRemoteUpdate({
                    target,
                    snapshotFingerprint: updateRequest.snapshotFingerprint,
                    now,
                    dedupeWindowMs,
                })) {
                    deliveriesByIndex[index] = buildCoalescedDelivery(target);
                    continue;
                }
                const capturedRequest = updateRequest;
                pendingConcurrentTasks.push(async () => {
                    deliveriesByIndex[index] = await sendDirectApnsLiveActivityUpdate({
                        target: { ...target, rawTokenEncrypted: target.rawTokenEncrypted ?? null },
                        request: capturedRequest,
                        config: config.directApns,
                        now,
                    });
                });
                continue;
            }

            if (mode === "background_wake_best_effort") {
                if (!target.expoPushToken) {
                    deliveriesByIndex[index] = {
                        targetId: target.id,
                        status: "failed",
                        code: "live_activity_expo_push_token_missing",
                    };
                    continue;
                }
                const now = new Date();
                if (shouldCoalesceRemoteUpdate({
                    target,
                    snapshotFingerprint: updateRequest.snapshotFingerprint,
                    now,
                    dedupeWindowMs,
                })) {
                    deliveriesByIndex[index] = buildCoalescedDelivery(target);
                    continue;
                }
                if (!(updateRequest.event === "update" && updateRequest.requestCleared) && shouldThrottleBackgroundWake({
                    target,
                    now,
                    minIntervalMs: backgroundWakeMinIntervalMs,
                })) {
                    deliveriesByIndex[index] = buildThrottledBackgroundWakeDelivery(target);
                    continue;
                }
                pendingBackgroundWakes.push({
                    index,
                    target,
                    expoPushToken: target.expoPushToken,
                    updateRequest,
                    now,
                });
                continue;
            }

            if (mode === "hosted_happier_relay") {
                const now = new Date();
                if (shouldCoalesceRemoteUpdate({
                    target,
                    snapshotFingerprint: updateRequest.snapshotFingerprint,
                    now,
                    dedupeWindowMs,
                })) {
                    deliveriesByIndex[index] = buildCoalescedDelivery(target);
                    continue;
                }
                const capturedRequest = updateRequest;
                pendingConcurrentTasks.push(async () => {
                    deliveriesByIndex[index] = await sendHostedRelayLiveActivityUpdate({
                        target: { ...target, rawTokenEncrypted: target.rawTokenEncrypted ?? null },
                        request: capturedRequest,
                        config: config.hostedRelay,
                        now,
                    });
                });
            }
        }

        if (pendingBackgroundWakes.length > 0) {
            const wakeResults = await sendExpoBackgroundWakeLiveActivityUpdates(
                pendingBackgroundWakes.map((entry) => ({
                    expoPushToken: entry.expoPushToken,
                    request: entry.updateRequest,
                })),
            );
            await recordBackgroundWakeDeliveryResults({
                items: pendingBackgroundWakes.map((entry, idx) => ({
                    targetId: entry.target.id,
                    snapshotFingerprint: entry.updateRequest.snapshotFingerprint,
                    now: entry.now,
                    result: wakeResults[idx]!,
                })),
            });
            for (let idx = 0; idx < pendingBackgroundWakes.length; idx += 1) {
                const entry = pendingBackgroundWakes[idx]!;
                deliveriesByIndex[entry.index] = {
                    targetId: entry.target.id,
                    ...wakeResults[idx]!,
                };
            }
        }

        if (pendingConcurrentTasks.length > 0) {
            await runWithConcurrencyLimit(
                pendingConcurrentTasks,
                LIVE_ACTIVITY_DELIVERY_CONCURRENCY,
                async (task) => { await task(); },
            );
        }

        const deliveries = deliveriesByIndex.filter((delivery) => delivery !== undefined);
        return reply.send({ success: true, deliveries } satisfies LiveActivityRemoteUpdateResponseV1);
    });
}

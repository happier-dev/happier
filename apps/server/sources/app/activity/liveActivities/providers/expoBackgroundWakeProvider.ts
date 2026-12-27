import { Expo } from "expo-server-sdk";

import { fitLiveActivityContent, LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES, type LiveActivityRemoteUpdateRequestV1 } from '@happier-dev/protocol/activity/live/remoteUpdates';

export type SendExpoBackgroundWakeLiveActivityUpdateParams = Readonly<{
    expoPushToken: string;
    request: LiveActivityRemoteUpdateRequestV1;
}>;

export type ExpoBackgroundWakeLiveActivityDeliveryResult = Readonly<
    | { status: "sent_best_effort" }
    | { status: "failed"; reason: string }
>;

type ExpoPushTicket = Readonly<{
    status?: unknown;
}>;

function countJsonBytes(value: unknown): number {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function buildExpoBackgroundWakeMessage(params: SendExpoBackgroundWakeLiveActivityUpdateParams) {
    return {
        to: params.expoPushToken,
        _contentAvailable: true,
        data: {
            type: "happier.liveActivityRemoteUpdate.v1",
            v: params.request.v,
            requestId: params.request.requestId,
            createdAt: params.request.createdAt,
            event: params.request.event,
            activityKey: params.request.activityKey,
            snapshotFingerprint: params.request.snapshotFingerprint,
            contentState: params.request.contentState ?? null,
            // Sealed to the Account; the app opens it. The Home never reads it.
            ...(params.request.event === "update" && params.request.encryptedContentStateV1
                ? { encryptedContentStateV1: params.request.encryptedContentStateV1 }
                : {}),
        },
    };
}

const expo = new Expo();
const EXPO_PUSH_CHUNK_CONCURRENCY = 4;

function hasExpoTicketError(value: unknown): boolean {
    if (!value || typeof value !== "object") return false;
    return (value as ExpoPushTicket).status === "error";
}

/**
 * Batches multiple background-wake Live Activity updates through one shared Expo client
 * and chunked push transport instead of one HTTP request per target.
 */
export async function sendExpoBackgroundWakeLiveActivityUpdates(
    items: readonly SendExpoBackgroundWakeLiveActivityUpdateParams[],
): Promise<ExpoBackgroundWakeLiveActivityDeliveryResult[]> {
    if (items.length === 0) return [];
    const results: Array<ExpoBackgroundWakeLiveActivityDeliveryResult | undefined> = new Array(items.length);
    const pending: Array<Readonly<{ index: number; message: ReturnType<typeof buildExpoBackgroundWakeMessage> }>> = [];
    const requestTemplateBaseBytes = new Map<LiveActivityRemoteUpdateRequestV1, number>();

    for (let index = 0; index < items.length; index += 1) {
        const params = items[index]!;
        if (!Expo.isExpoPushToken(params.expoPushToken)) {
            results[index] = { status: "failed", reason: "invalid_expo_push_token" };
            continue;
        }
        let message = buildExpoBackgroundWakeMessage(params);
        let baseBytes = requestTemplateBaseBytes.get(params.request);
        if (baseBytes === undefined) {
            baseBytes = countJsonBytes(buildExpoBackgroundWakeMessage({
                expoPushToken: "",
                request: params.request,
            })) - 2;
            requestTemplateBaseBytes.set(params.request, baseBytes);
        }
        const messageBytes = baseBytes + Buffer.byteLength(JSON.stringify(params.expoPushToken), "utf8");
        if (messageBytes > LIVE_ACTIVITY_CONTENT_STATE_MAX_BYTES) {
            const { contentState } = params.request;
            const encode = (state: typeof contentState) => ({ ...message, data: { ...message.data, contentState: state ?? null } });
            const fitted = contentState ? fitLiveActivityContent(contentState, encode) : null;
            if (!fitted) {
                results[index] = { status: "failed", reason: "expo_background_wake_payload_too_large" };
                continue;
            }
            message = encode(fitted);
        }
        pending.push({ index, message });
    }

    if (pending.length > 0) {
        const chunks: Array<Readonly<{
            chunk: ReturnType<typeof buildExpoBackgroundWakeMessage>[];
            chunkEntries: Array<Readonly<{ index: number; message: ReturnType<typeof buildExpoBackgroundWakeMessage> }>>;
        }>> = [];
        let offset = 0;
        for (const chunk of expo.chunkPushNotifications(pending.map((entry) => entry.message))) {
            const chunkEntries = pending.slice(offset, offset + chunk.length);
            offset += chunk.length;
            chunks.push({
                chunk: chunk as ReturnType<typeof buildExpoBackgroundWakeMessage>[],
                chunkEntries,
            });
        }

        let nextChunkIndex = 0;
        const workerCount = Math.min(EXPO_PUSH_CHUNK_CONCURRENCY, chunks.length);
        await Promise.all(Array.from({ length: workerCount }, async () => {
            while (nextChunkIndex < chunks.length) {
                const { chunk, chunkEntries } = chunks[nextChunkIndex]!;
                nextChunkIndex += 1;
                try {
                    const tickets = await expo.sendPushNotificationsAsync(chunk);
                    for (let i = 0; i < chunkEntries.length; i += 1) {
                        const entry = chunkEntries[i]!;
                        const ticket = tickets[i];
                        results[entry.index] = hasExpoTicketError(ticket)
                            ? { status: "failed", reason: "expo_background_wake_ticket_error" }
                            : { status: "sent_best_effort" };
                    }
                } catch {
                    for (const entry of chunkEntries) {
                        results[entry.index] = { status: "failed", reason: "expo_background_wake_transport_error" };
                    }
                }
            }
        }));
    }

    return results.map((result) => result ?? { status: "failed", reason: "expo_background_wake_transport_error" });
}

export async function sendExpoBackgroundWakeLiveActivityUpdate(
    params: SendExpoBackgroundWakeLiveActivityUpdateParams,
): Promise<ExpoBackgroundWakeLiveActivityDeliveryResult> {
    const [result] = await sendExpoBackgroundWakeLiveActivityUpdates([params]);
    return result!;
}

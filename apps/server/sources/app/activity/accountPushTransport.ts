import { Expo, type ExpoPushMessage } from "expo-server-sdk";
import { collectExpoPushTokensMarkedUnregistered, getExpoErrorCode } from '@happier-dev/protocol/push/expoPushDelivery';

import { inTx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { markAccountPushRegistrationsChanged } from "./markAccountPushRegistrationsChanged";
import { log } from "@/utils/logging/log";

const expo = new Expo();
const EXPO_PUSH_CHUNK_CONCURRENCY = 4;

export type AccountPushSendResult = Readonly<{
    acceptedCount: number;
    failedCount: number;
    /** Failed deliveries whose unregistered token was retired. */
    retiredCount: number;
    invalidCredentials: boolean;
    /** The deliveries whose Expo ticket was `ok`. */
    accepted: ReadonlySet<AccountPushDelivery>;
}>;

export type AccountPushDelivery = Readonly<{
    accountId: string;
    token: string;
    message: ExpoPushMessage;
}>;

async function deleteInvalidAccountPushTokens(deliveries: ReadonlyArray<AccountPushDelivery>): Promise<void> {
    if (deliveries.length === 0) return;
    await inTx(async tx => {
        let removedCount = 0;
        for (const chunk of portableQueryChunks({ values: deliveries, bindingsPerValue: 2 })) {
            const removed = await tx.accountPushToken.deleteMany({
                where: { OR: chunk.map(({ accountId, token }) => ({ accountId, token })) },
            });
            removedCount += removed.count;
        }
        if (removedCount > 0) {
            await markAccountPushRegistrationsChanged(tx, deliveries.map(delivery => delivery.accountId));
        }
    });
}

/**
 * The one Account push transport: chunking, ticket inspection, and invalid-token
 * cleanup for every Account-addressed Expo message this Home submits.
 *
 * Badge refresh and the remote-alert leg differ only in payload; a second copy
 * of this loop would let their token cleanup and chunking drift apart.
 */
export async function sendAccountExpoPushMessages(
    deliveries: ReadonlyArray<AccountPushDelivery>,
    logModule: string,
    options?: Readonly<{ retryRateLimited?: boolean }>,
): Promise<AccountPushSendResult> {
    let acceptedCount = 0;
    let retiredCount = 0;
    let invalidCredentials = false;
    const accepted = new Set<AccountPushDelivery>();
    const validDeliveries = deliveries.filter((delivery) => Expo.isExpoPushToken(delivery.message.to));

    const invalidDeliveries = new Map<string, AccountPushDelivery>();
    const chunks: Array<Readonly<{ chunk: ExpoPushMessage[]; chunkDeliveries: AccountPushDelivery[] }>> = [];
    let deliveryOffset = 0;
    for (const chunk of expo.chunkPushNotifications(validDeliveries.map((delivery) => delivery.message))) {
        const chunkDeliveries = validDeliveries.slice(deliveryOffset, deliveryOffset + chunk.length);
        deliveryOffset += chunk.length;
        chunks.push({ chunk, chunkDeliveries });
    }

    async function sendChunk(
        { chunk, chunkDeliveries }: (typeof chunks)[number],
        rateLimited?: AccountPushDelivery[],
    ): Promise<void> {
        try {
            const ticketChunk = await expo.sendPushNotificationsAsync(chunk);
            ticketChunk.slice(0, chunk.length).forEach((ticket, index) => {
                const delivery = chunkDeliveries[index];
                if (!delivery) return;
                if (ticket.status === 'ok') {
                    acceptedCount += 1;
                    accepted.add(delivery);
                } else if (rateLimited && getExpoErrorCode(ticket) === 'MessageRateExceeded') {
                    rateLimited.push(delivery);
                }
            });
            invalidCredentials ||= ticketChunk.some(ticket => getExpoErrorCode(ticket) === 'InvalidCredentials');
            const invalidTokens = new Set(
                collectExpoPushTokensMarkedUnregistered({
                    messages: chunk,
                    tickets: ticketChunk,
                }),
            );
            if (invalidTokens.size > 0) {
                for (const delivery of chunkDeliveries) {
                    if (!invalidTokens.has(delivery.token)) continue;
                    invalidDeliveries.set(`${delivery.accountId}:${delivery.token}`, delivery);
                    if (!accepted.has(delivery) && delivery.message.to === delivery.token) retiredCount += 1;
                }
            }
        } catch (error) {
            log({ module: logModule, level: "warn" }, "failed to send Expo push chunk", error);
        }
    }

    let nextChunkIndex = 0;
    const workerCount = Math.min(EXPO_PUSH_CHUNK_CONCURRENCY, chunks.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextChunkIndex < chunks.length) {
            const batch = chunks[nextChunkIndex]!;
            nextChunkIndex += 1;
            const rateLimited: AccountPushDelivery[] | undefined = options?.retryRateLimited ? [] : undefined;
            await sendChunk(batch, rateLimited);
            // Retry only explicit refusals for these phones. A transport error may already have reached Expo.
            if (rateLimited?.length) {
                await sendChunk({ chunk: rateLimited.map(delivery => delivery.message), chunkDeliveries: rateLimited });
            }
        }
    }));

    await deleteInvalidAccountPushTokens([...invalidDeliveries.values()]);
    const failedCount = deliveries.length - acceptedCount;
    if (failedCount > 0) log({ module: logModule, level: 'warn', acceptedCount, failedCount }, 'Expo push service acceptance was not confirmed for every recipient');
    return { acceptedCount, failedCount, retiredCount, invalidCredentials, accepted };
}

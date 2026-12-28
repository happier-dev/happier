import type { Tx } from "@/storage/inTx";

export type PluginWebhookAccountEncryptionTransitionInventoryV1 =
    | Readonly<{ status: "empty" }>
    | Readonly<{ status: "payloads_present" }>;

/** Payload-bearing webhook deliveries stay in their queue until delivery or expiry clears the payload. */
export async function assertPluginWebhookPayloadsEmptyForAccountEncryptionTransitionInTx(
    tx: Tx,
    accountId: string,
): Promise<PluginWebhookAccountEncryptionTransitionInventoryV1> {
    const payload = await tx.pluginWebhookDelivery.findFirst({
        where: {
            accountId,
            payloadBytes: { gt: 0n },
        },
        select: { id: true },
    });
    return payload === null
        ? { status: "empty" }
        : { status: "payloads_present" };
}

import { applyPendingSessionStateChange } from "@/app/session/pending/applyPendingSessionStateChange";
import { lockPendingWriteTargetsInTx } from "@/app/session/pending/lockPendingWriteTargetsInTx";
import type { Tx } from "@/storage/inTx";

/**
 * Replacement/reconnect contraction. Presence invokes this in the same transaction before it
 * commits a successor publisher fence, so every matching row is inherited by definition. Time
 * is deliberately absent: possible provider effect becomes durable uncertainty immediately.
 */
export async function blockInheritedProviderDeliveryClaims(params: Readonly<{
    tx: Tx;
    sessionId: string;
}>): Promise<{
    blockedCount: number;
    pendingVersion: number;
    pendingCount: number;
    pendingBlockedCount: number;
} | null> {
    const claimed = { sessionId: params.sessionId, status: "queued", deliveryState: "delivering" } as const;
    const inherited = await params.tx.sessionPendingMessage.findMany({ where: claimed, select: { localId: true } });
    if (inherited.length === 0) return null;
    await lockPendingWriteTargetsInTx(params.tx, params.sessionId, { localIds: inherited.map(row => row.localId) });
    const blocked = await params.tx.sessionPendingMessage.updateMany({
        where: claimed,
        data: {
            deliveryState: "blocked",
            deliveryBlockedReason: "delivery_outcome_uncertain",
        },
    });
    if (blocked.count === 0) return null;
    const state = await applyPendingSessionStateChange({
        tx: params.tx,
        sessionId: params.sessionId,
        pendingBlockedCountDelta: blocked.count,
    });
    return {
        blockedCount: blocked.count,
        pendingVersion: state.pendingVersion,
        pendingCount: state.pendingCount,
        pendingBlockedCount: state.pendingBlockedCount,
    };
}

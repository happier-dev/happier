import type { Tx } from "@/storage/inTx";

const RECONCILE_EPOCH_PREFIX = "billing.reconcile-epoch.v1:";

function parseReconcileEpoch(raw: string | undefined): { issued: number; applied: number } {
    if (!raw) return { issued: 0, applied: 0 };
    try {
        const parsed = JSON.parse(raw) as { issued?: unknown; applied?: unknown };
        const issued = typeof parsed.issued === "number" && Number.isSafeInteger(parsed.issued) && parsed.issued >= 0 ? parsed.issued : 0;
        const applied = typeof parsed.applied === "number" && Number.isSafeInteger(parsed.applied) && parsed.applied >= 0 ? parsed.applied : 0;
        return { issued, applied };
    } catch {
        return { issued: 0, applied: 0 };
    }
}

async function readReconcileEpochInTx(tx: Tx, ref: string) {
    const key = `${RECONCILE_EPOCH_PREFIX}${ref}`;
    const row = await tx.simpleCache.findUnique({ where: { key }, select: { value: true } });
    return parseReconcileEpoch(row?.value);
}

async function writeReconcileEpochInTx(tx: Tx, ref: string, issued: number, applied: number) {
    const key = `${RECONCILE_EPOCH_PREFIX}${ref}`;
    const value = JSON.stringify({ issued, applied });
    await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/** Removes the Account-scoped reconciliation epoch marker during Account erasure. */
export async function clearBillingReconcileEpochInTx(tx: Tx, accountId: string): Promise<void> {
    await tx.simpleCache.deleteMany({ where: { key: `${RECONCILE_EPOCH_PREFIX}${accountId}` } });
}

/** Issue before provider I/O in a transaction that serializes changes to this ref. */
export async function issueBillingReconcileEpochInTx(tx: Tx, ref: string): Promise<number> {
    const state = await readReconcileEpochInTx(tx, ref);
    const epoch = state.issued + 1;
    await writeReconcileEpochInTx(tx, ref, epoch, state.applied);
    return epoch;
}

/** Commit with the projection so an older provider result cannot replace it. */
export async function acceptBillingReconcileEpochInTx(tx: Tx, ref: string, epoch: number): Promise<boolean> {
    const state = await readReconcileEpochInTx(tx, ref);
    if (state.applied >= epoch) return false;
    await writeReconcileEpochInTx(tx, ref, Math.max(state.issued, epoch), epoch);
    return true;
}

/** A confirmed local provider mutation supersedes all previously issued reads. */
export async function supersedeBillingReconcileEpochInTx(tx: Tx, ref: string): Promise<void> {
    const state = await readReconcileEpochInTx(tx, ref);
    const epoch = state.issued + 1;
    await writeReconcileEpochInTx(tx, ref, epoch, epoch);
}

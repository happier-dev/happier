/**
 * Shared server-worker lease boundary arithmetic (`<=` expired, `>` active).
 * Consumed by server worker owners without introducing a generic job table.
 */
export function isWorkerLeaseExpired(leaseExpiresAt: Date | null, now: Date): boolean {
    if (!leaseExpiresAt) return false;
    return leaseExpiresAt.getTime() <= now.getTime();
}

export function isWorkerLeaseActive(leaseExpiresAt: Date | null, now: Date): boolean {
    if (!leaseExpiresAt) return false;
    return leaseExpiresAt.getTime() > now.getTime();
}

export function workerLeaseExpiredWhere(now: Date): Readonly<{ lte: Date }> {
    return { lte: now };
}

export function workerLeaseActiveWhere(now: Date): Readonly<{ gt: Date }> {
    return { gt: now };
}

export function resolveWorkerLeaseExpiresAt(params: Readonly<{
    now: Date;
    leaseDurationMs: number;
    defaultDurationMs?: number;
}>): Date {
    const fallback = params.defaultDurationMs ?? 30_000;
    const durationMs = Number.isFinite(params.leaseDurationMs) && params.leaseDurationMs > 0
        ? Math.floor(params.leaseDurationMs)
        : fallback;
    return new Date(params.now.getTime() + durationMs);
}

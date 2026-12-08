export const usageRetentionBoundaryScope = 'retention_boundary';

/** Old markers still establish a checkpoint, but did not record the first loss. */
export function readUsageRetentionAffectedSinceMs(row: { metadata?: unknown }): number | null {
    const metadata = row.metadata;
    if (!metadata || typeof metadata !== 'object') return null;
    const from = Reflect.get(metadata, 'retentionAffectedSinceMs');
    return typeof from === 'number' && Number.isSafeInteger(from) ? from : null;
}

export function overlapsUsageRetentionLoss(row: { observedAt: Date; metadata?: unknown },
    range?: Readonly<{ startMs?: number; endMs?: number }>): boolean {
    const checkpointAt = row.observedAt.getTime();
    if (range?.startMs !== undefined && range.startMs > checkpointAt) return false;
    const affectedSince = readUsageRetentionAffectedSinceMs(row);
    return range?.endMs === undefined || affectedSince === null || range.endMs > affectedSince;
}

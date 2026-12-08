import type { MachineLiveStreamControlLeaseV1 } from '@happier-dev/protocol';

export type SimulatorInputLeaseManager = Readonly<{
    acquire: (input: Readonly<{
        streamId: string;
        sourceId: string;
        holderId: string;
        requesterAccountId?: string;
        nowMs: number;
    }>) => Readonly<{ ok: true; lease: MachineLiveStreamControlLeaseV1 } | { ok: false; reasonCode: 'lease_already_held' }>;
    release: (input: Readonly<{
        streamId: string;
        sourceId: string;
        leaseId: string;
        requesterAccountId?: string;
    }>) => Readonly<{ ok: true } | { ok: false; reasonCode: 'input_lease_mismatch' }>;
    retireAttachment: (input: Readonly<{ streamId: string; sourceId: string }>) => void;
    read: (input: Readonly<{ streamId: string; sourceId: string; nowMs: number; requesterAccountId?: string }>) => MachineLiveStreamControlLeaseV1 | null;
}>;

export function createSimulatorInputLeaseManager(input: Readonly<{ ttlMs: number }>): SimulatorInputLeaseManager {
    const leasesBySource = new Map<string, Readonly<{ lease: MachineLiveStreamControlLeaseV1; requesterAccountId?: string }>>();
    const ttlMs = Math.max(1, Math.floor(input.ttlMs));

    // Viewer streams share physical input. The source owns exclusivity; the
    // stream and holder identify the one controller allowed to renew or release.
    const readActive = (sourceId: string, nowMs: number) => {
        const existing = leasesBySource.get(sourceId) ?? null;
        if (!existing) return null;
        if (existing.lease.expiresAtMs <= nowMs) {
            leasesBySource.delete(sourceId);
            return null;
        }
        return existing;
    };

    return {
        acquire: (request) => {
            const existing = readActive(request.sourceId, request.nowMs);
            if (existing && (existing.lease.streamId !== request.streamId || existing.lease.holderId !== request.holderId
                || existing.requesterAccountId !== request.requesterAccountId)) {
                return { ok: false, reasonCode: 'lease_already_held' };
            }
            const lease: MachineLiveStreamControlLeaseV1 = {
                v: 1,
                leaseId: `${request.streamId}:${request.sourceId}:${request.holderId}:${request.nowMs}`,
                streamId: request.streamId,
                sourceId: request.sourceId,
                holderId: request.holderId,
                mode: 'exclusive',
                acquiredAtMs: request.nowMs,
                expiresAtMs: request.nowMs + ttlMs,
            };
            leasesBySource.set(request.sourceId, { lease, requesterAccountId: request.requesterAccountId });
            return { ok: true, lease };
        },
        release: (request) => {
            const existing = leasesBySource.get(request.sourceId);
            if (!existing || existing.lease.streamId !== request.streamId || existing.lease.leaseId !== request.leaseId
                || existing.requesterAccountId !== request.requesterAccountId) {
                return { ok: false, reasonCode: 'input_lease_mismatch' };
            }
            leasesBySource.delete(request.sourceId);
            return { ok: true };
        },
        retireAttachment: ({ streamId, sourceId }) => {
            if (leasesBySource.get(sourceId)?.lease.streamId === streamId) leasesBySource.delete(sourceId);
        },
        read: (request) => {
            const existing = readActive(request.sourceId, request.nowMs);
            // The authenticated relay already binds the exact viewer socket and stream. Direct
            // Action/RPC dispatch supplies its admitted Account when reading a pooled input lease.
            return existing?.lease.streamId === request.streamId
                && (request.requesterAccountId === undefined || existing.requesterAccountId === request.requesterAccountId)
                ? existing.lease : null;
        },
    };
}

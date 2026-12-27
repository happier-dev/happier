import { log } from '@/log';
import { createLoopbackTunnelStore } from './store';
import type {
    LoopbackTunnelAdapter,
    LoopbackTunnelFailureCodes,
    LoopbackTunnelLease,
    LoopbackTunnelLimitation,
    LoopbackTunnelLifecycleEvent,
    LoopbackTunnelNativeEvent,
    LoopbackTunnelProbeResult,
    LoopbackTunnelRequest,
    LoopbackTunnelSupervisor,
    LoopbackTunnelSupervisorOptions,
} from './types';

const DEFAULT_FAILURE_CODES: Required<LoopbackTunnelFailureCodes> = {
    suspended: 'loopback_tunnel_suspended',
    probeFailed: 'loopback_tunnel_probe_failed',
    staleGeneration: 'loopback_tunnel_stale_generation',
    disposed: 'loopback_tunnel_disposed',
};

/**
 * A tunnel was already acquired and then failed verification. Cleanup errors
 * remain available for lifecycle diagnostics and retry custody, but cannot
 * replace the post-acquisition failure that carrier policy must classify.
 */
export class LoopbackTunnelPostAcquisitionError extends Error {
    readonly cleanupError: unknown;
    readonly transient: boolean;

    constructor(message: string, options?: Readonly<{ cleanupError?: unknown; transient?: boolean }>) {
        super(message);
        this.name = 'LoopbackTunnelPostAcquisitionError';
        this.cleanupError = options?.cleanupError;
        this.transient = options?.transient === true;
    }
}

/**
 * Lifecycle-only owner for every native loopback tunnel (SSH, Iroh). Native
 * adapters retain all socket and byte-copy ownership; this owner provides lease
 * keying, in-flight dedupe with reference counts, bounded probes, failed-start
 * diagnostics, degrade/restart, foreground recovery, and scoped release.
 */
export function createLoopbackTunnelSupervisor<
    Request extends LoopbackTunnelRequest,
    Lease extends LoopbackTunnelLease,
    Limitation extends LoopbackTunnelLimitation = LoopbackTunnelLimitation,
    Native = unknown,
>(input: LoopbackTunnelSupervisorOptions<Request, Lease, Limitation, Native>): LoopbackTunnelSupervisor<Request, Lease, Limitation> {
    const store = createLoopbackTunnelStore<Lease, Limitation, Request>({
        foregroundLimitation: input.platformLimitations?.foreground ?? null,
        suspendedLimitation: input.platformLimitations?.suspended ?? null,
    });
    const failureCodes: Required<LoopbackTunnelFailureCodes> = {
        suspended: input.failureCodes?.suspended ?? DEFAULT_FAILURE_CODES.suspended,
        probeFailed: input.failureCodes?.probeFailed ?? DEFAULT_FAILURE_CODES.probeFailed,
        staleGeneration: input.failureCodes?.staleGeneration ?? DEFAULT_FAILURE_CODES.staleGeneration,
        disposed: input.failureCodes?.disposed ?? DEFAULT_FAILURE_CODES.disposed,
    };
    /**
     * Acquisition admission closes synchronously when disposal begins (A9
     * lifecycle closure). Starts already admitted keep settling through the
     * disposal pass; a failed disposal reopens admission because the same
     * owner stays live for its documented retry.
     */
    let admissionClosed = false;
    /**
     * One shared acquisition per key. Callers that join before the acquisition counts its references
     * are retained by it; a caller that joins after (the already-verified path counts synchronously)
     * takes its own reference once the lease is stored, so every holder's release is matched.
     */
    type AcquisitionReferences = { count: number; counted: boolean };
    const pending = new Map<string, { promise: Promise<Lease>; references: AcquisitionReferences }>();
    const countReferences = (references: AcquisitionReferences): number => {
        references.counted = true;
        return references.count;
    };
    // A failed retirement still owns its native handle. Keep the key closed until a retry stops it.
    const retirements = new Map<string, Promise<void> | null>();
    const pendingStops = new Map<string, Promise<void>>();
    const nativeSubscriptions = new Map<string, () => void>();
    const listeners = new Set<(event: LoopbackTunnelLifecycleEvent<Lease>) => void>();
    const probeTimeoutMs = input.probeTimeoutMs ?? 15_000;
    const probeTimeoutReason = input.probeTimeoutReason ?? 'probe-timeout';

    function removeNativeSubscription(nativeTunnelId: string | null): void {
        if (!nativeTunnelId) return;
        nativeSubscriptions.get(nativeTunnelId)?.();
        nativeSubscriptions.delete(nativeTunnelId);
    }

    function assertNotRetiring(key: string): void {
        if (retirements.has(key)) throw new Error('loopback_tunnel_retired');
    }

    function stopNativeTunnel(key: string, nativeTunnelId: string): Promise<void> {
        const pending = pendingStops.get(nativeTunnelId);
        if (pending) return pending;
        removeNativeSubscription(nativeTunnelId);
        const stored = store.getByKey(key);
        if (stored?.nativeTunnelId === nativeTunnelId && stored.lease.status !== 'stopped') {
            for (const listener of listeners) listener({ type: 'stopping', lease: stored.lease });
        }
        const stop = input.adapter.stopLoopbackTunnel(nativeTunnelId).finally(() => {
            pendingStops.delete(nativeTunnelId);
        });
        pendingStops.set(nativeTunnelId, stop);
        return stop;
    }

    function notifyNativeEvent(key: string, nativeTunnelId: string, event: LoopbackTunnelNativeEvent): void {
        if (retirements.has(key)) return;
        const stored = store.getByKey(key);
        if (!stored || stored.nativeTunnelId !== nativeTunnelId || event.tunnelHandle !== nativeTunnelId) return;
        const nextLease = input.updateLeaseForNativeEvent?.(stored.lease, event) ?? stored.lease;
        const status = event.type === 'ready' || event.type === 'path_changed'
            ? 'ready'
            : event.type === 'degraded'
                ? 'degraded'
                : event.type === 'closed'
                    ? 'stopped'
                    : stored.lease.status;
        const projected = { ...nextLease, status } as Lease;
        store.put(key, { ...stored, lease: projected });
        const lifecycleEvent: LoopbackTunnelLifecycleEvent<Lease> = { ...event, lease: projected };
        for (const listener of listeners) listener(lifecycleEvent);
        if (event.type === 'closed') {
            // Only authoritative native closure is terminal for this handle.
            // An `error` event reports a failed status observation; the adapter
            // continues polling and may still observe a later ready/path fact.
            removeNativeSubscription(nativeTunnelId);
            void detachStoppedNativeTunnel(key).catch(() => {
                const current = store.getByKey(key);
                if (current) store.updateStatus(current.lease.leaseId, 'failed');
            });
        }
    }

    function subscribeToNativeEvents(key: string, nativeTunnelId: string): void {
        removeNativeSubscription(nativeTunnelId);
        // Acquisition or a foreground probe can finish after suspension.
        // Keep the admitted lease, but do not restart its status observation.
        if (store.isSuspended()) return;
        const unsubscribe = input.adapter.subscribeLoopbackTunnelEvents?.(
            nativeTunnelId,
            (event) => notifyNativeEvent(key, nativeTunnelId, event),
        );
        if (unsubscribe) nativeSubscriptions.set(nativeTunnelId, unsubscribe);
    }

    async function runBoundedProbe(url: string, request: Request): Promise<LoopbackTunnelProbeResult> {
        let timeout: ReturnType<typeof setTimeout> | null = null;
        try {
            return await Promise.race([
                input.probe(url, request),
                new Promise<LoopbackTunnelProbeResult>((resolve) => {
                    timeout = setTimeout(() => resolve({ ok: false, reason: probeTimeoutReason, transient: true }), probeTimeoutMs);
                }),
            ]);
        } finally {
            if (timeout) clearTimeout(timeout);
        }
    }

    /** Marks a stale ready lease degraded, stops its native tunnel, and keeps the entry for replacement. */
    async function degradeStoredLease(key: string, failureMessage: string): Promise<void> {
        const stale = store.getByKey(key);
        if (!stale) return;
        store.updateStatus(stale.lease.leaseId, 'degraded');
        if (stale.nativeTunnelId) {
            try {
                await stopNativeTunnel(key, stale.nativeTunnelId);
            } catch (cleanupError) {
                throw new LoopbackTunnelPostAcquisitionError(failureMessage, { cleanupError });
            }
            const degraded = store.getByKey(key);
            if (degraded) store.put(key, { ...degraded, nativeTunnelId: null });
        }
    }

    /** Stops a stored native tunnel and detaches it while preserving the lease entry. */
    async function detachStoppedNativeTunnel(key: string): Promise<void> {
        const stale = store.getByKey(key);
        if (!stale?.nativeTunnelId) return;
        await stopNativeTunnel(key, stale.nativeTunnelId);
        const current = store.getByKey(key);
        if (current?.nativeTunnelId === stale.nativeTunnelId) {
            store.put(key, { ...current, nativeTunnelId: null });
        }
    }

    async function stopAndRemoveStoredTunnel(key: string): Promise<void> {
        const stored = store.getByKey(key);
        if (!stored) return;
        try {
            if (stored.nativeTunnelId) await stopNativeTunnel(key, stored.nativeTunnelId);
        } catch (error) {
            store.updateStatus(stored.lease.leaseId, 'failed');
            throw error;
        }
        const current = store.getByKey(key);
        if (current?.lease.leaseId === stored.lease.leaseId
            && (current.nativeTunnelId === stored.nativeTunnelId || current.nativeTunnelId === null)) {
            store.deleteByKey(key);
        }
    }

    function retireTunnel(key: string): Promise<void> {
        const retirement = retirements.get(key);
        if (retirement) return retirement;

        const acquisition = pending.get(key)?.promise;
        retirements.set(key, null);
        const attempt = (async () => {
            try {
                // Close the installed handle now. A start already in progress can
                // hand back another handle, so take custody of that handle as well.
                await stopAndRemoveStoredTunnel(key);
                await acquisition?.catch(() => undefined);
                await stopAndRemoveStoredTunnel(key);
                retirements.delete(key);
            } catch (error) {
                retirements.set(key, null);
                throw error;
            }
        })();
        retirements.set(key, attempt);
        return attempt;
    }

    /**
     * Final owner cleanup is intentionally different from a caller release:
     * callers that shared an acquisition may each hold a reference, while a
     * failed acquisition returned no releasable handle at all. Disposal waits
     * for acquisitions already owned by this supervisor, then stops each exact
     * native handle once regardless of its reference count. Failed stops remain
     * stored so the same owner can retry them on a later disposal attempt.
     */
    async function dispose(): Promise<void> {
        // Admission shuts synchronously before the first await, so no start can
        // be admitted after disposal begins. Starts admitted before this point
        // settle below, and every handle they produced is stopped by this same
        // disposal pass rather than outliving the supervisor.
        admissionClosed = true;
        try {
            await Promise.allSettled([...pending.values()].map(({ promise }) => promise));
            const errors: unknown[] = [];
            for (const lease of store.snapshot().leases) {
                try {
                    const retirement = retirements.get(lease.key);
                    if (retirement) await retirement;
                    else await stopAndRemoveStoredTunnel(lease.key);
                    retirements.delete(lease.key);
                } catch (error) {
                    errors.push(error);
                }
            }
            if (errors.length === 1) throw errors[0];
            if (errors.length > 1) throw new AggregateError(errors, 'Failed to dispose every loopback tunnel.');
        } catch (error) {
            // A failed disposal keeps this supervisor as the live owner for its
            // documented retry, so acquisition admission reopens.
            admissionClosed = false;
            throw error;
        }
    }

    return {
        async ensureTunnel(request) {
            if (admissionClosed) throw new Error(failureCodes.disposed);
            if (store.isSuspended()) throw new Error(failureCodes.suspended);
            const key = input.buildKey(request);
            assertNotRetiring(key);
            for (let inFlight = pending.get(key); inFlight; inFlight = pending.get(key)) {
                if (!inFlight.references.counted) {
                    inFlight.references.count += 1;
                    const lease = await inFlight.promise;
                    assertNotRetiring(key);
                    return lease;
                }
                const lease = await inFlight.promise;
                assertNotRetiring(key);
                if (store.retain(key)) return lease;
                // Every other holder released it meanwhile: acquire it afresh below.
            }

            const generation = input.getGeneration?.();
            const references: AcquisitionReferences = { count: 1, counted: false };
            const startPromise = (async () => {
                const incumbent = store.getByKey(key);
                const closing = incumbent?.lease.status === 'ready' && incumbent.nativeTunnelId
                    ? pendingStops.get(incumbent.nativeTunnelId) : undefined;
                if (closing) {
                    // The last holder is closing this handle. A new demand cannot borrow it.
                    await closing;
                    assertNotRetiring(key);
                    if (store.isSuspended()) throw new Error(failureCodes.suspended);
                }
                const existing = store.getByKey(key);
                let retainedReferenceCount = 0;
                const reprobeDegraded = input.adapter.retainsListenerWhileDegraded
                    && existing?.lease.status === 'degraded'
                    && existing.nativeTunnelId !== null
                    && nativeSubscriptions.has(existing.nativeTunnelId);
                if (existing && (existing.lease.status === 'ready' || reprobeDegraded)
                    && existing.referenceCount > 0 && existing.lease.localUrl) {
                    const alreadyVerified = !reprobeDegraded && input.buildVerificationKey !== undefined
                        && input.buildVerificationKey(existing.request) === input.buildVerificationKey(request);
                    const existingProbe = alreadyVerified
                        ? { ok: true as const }
                        : await runBoundedProbe(existing.lease.localUrl, request);
                    assertNotRetiring(key);
                    // The native handle may close or lose its last holder during the probe.
                    const current = store.getByKey(key);
                    if (current && current.nativeTunnelId === existing.nativeTunnelId && current.referenceCount > 0
                        && (current.lease.status === 'ready' || current.lease.status === 'degraded')) {
                        if (existingProbe.ok) {
                            // Foreground probes must use the newest successfully verified request.
                            const lease = { ...current.lease, status: 'ready' } as Lease;
                            store.put(key, {
                                ...current,
                                lease,
                                request,
                                referenceCount: current.referenceCount + countReferences(references),
                            });
                            return lease;
                        }
                        const message = `${failureCodes.probeFailed}:${existingProbe.reason}`;
                        if (reprobeDegraded && existingProbe.transient) {
                            // Keep routing demand through the listener that can redial this Home.
                            throw new LoopbackTunnelPostAcquisitionError(message, { transient: true });
                        }
                        retainedReferenceCount = current.referenceCount;
                        await degradeStoredLease(key, message);
                        if (reprobeDegraded) throw new LoopbackTunnelPostAcquisitionError(message);
                    }
                }
                const stoppedExisting = store.getByKey(key);
                if (stoppedExisting && (stoppedExisting.lease.status !== 'ready' || stoppedExisting.referenceCount === 0)) {
                    retainedReferenceCount = Math.max(retainedReferenceCount, stoppedExisting.referenceCount);
                    try {
                        await detachStoppedNativeTunnel(key);
                    } catch (cleanupError) {
                        throw new LoopbackTunnelPostAcquisitionError(
                            `${failureCodes.probeFailed}:cleanup-pending`,
                            { cleanupError },
                        );
                    }
                }

                assertNotRetiring(key);
                let started: Awaited<ReturnType<LoopbackTunnelAdapter<Request, Native>['startLoopbackTunnel']>>;
                try {
                    started = await input.adapter.startLoopbackTunnel(request);
                } catch (error) {
                    const limitation = input.limitationForStartError?.(error) ?? null;
                    if (limitation) store.setRuntimeLimitation(limitation);
                    throw error;
                }
                const localUrl = `http://127.0.0.1:${started.localPort}`;
                const lease = input.createLease({
                    key,
                    request,
                    localPort: started.localPort,
                    ...(generation === undefined ? {} : { generation }),
                    ...(started.native === undefined ? {} : { native: started.native }),
                });
                // Only stable lease IDs can carry pre-existing holders to the
                // new native tunnel. Those holders can release only that ID.
                if (lease.leaseId !== stoppedExisting?.lease.leaseId) retainedReferenceCount = 0;
                const keepRetiredHandleForCleanup = () => {
                    if (!retirements.has(key)) return;
                    store.put(key, {
                        lease: { ...lease, status: 'stopped' },
                        nativeTunnelId: started.nativeTunnelId,
                        referenceCount: 0,
                        request,
                    });
                    assertNotRetiring(key);
                };
                keepRetiredHandleForCleanup();
                // Probe the exact origin the lease publishes (carriers may report
                // their own loopback origin, e.g. the native Iroh lease origin).
                const probeResult = await runBoundedProbe(lease.localUrl ?? localUrl, request);
                keepRetiredHandleForCleanup();
                if (!probeResult.ok) {
                    const limitation = input.limitationForProbeFailure?.(probeResult.reason) ?? null;
                    if (limitation) store.setRuntimeLimitation(limitation);
                    // Keep failed-lease bookkeeping (with the native id) so a cleanup stop that
                    // fails can be retried through releaseTunnel instead of leaking the tunnel.
                    const failedLease = { ...lease, status: 'failed' } as Lease;
                    store.put(key, {
                        lease: failedLease,
                        nativeTunnelId: started.nativeTunnelId,
                        referenceCount: retainedReferenceCount + countReferences(references),
                        request,
                    });
                    const message = `${failureCodes.probeFailed}:${probeResult.reason}`;
                    const transient = probeResult.transient === true;
                    try {
                        await stopNativeTunnel(key, started.nativeTunnelId);
                        store.deleteByKey(key);
                    } catch (cleanupError) {
                        store.updateStatus(failedLease.leaseId, 'failed');
                        throw new LoopbackTunnelPostAcquisitionError(message, { cleanupError, transient });
                    }
                    throw new LoopbackTunnelPostAcquisitionError(message, { transient });
                }
                if (generation !== undefined && input.getGeneration?.() !== generation) {
                    try {
                        await stopNativeTunnel(key, started.nativeTunnelId);
                    } catch (cleanupError) {
                        throw new LoopbackTunnelPostAcquisitionError(
                            failureCodes.staleGeneration,
                            { cleanupError },
                        );
                    }
                    throw new Error(failureCodes.staleGeneration);
                }
                // A verified healthy lease invalidates stale failure diagnostics.
                store.clearRuntimeLimitations();
                store.put(key, {
                    lease,
                    nativeTunnelId: started.nativeTunnelId,
                    referenceCount: retainedReferenceCount + countReferences(references),
                    request,
                });
                subscribeToNativeEvents(key, started.nativeTunnelId);
                return lease;
            })();

            const acquisition = { promise: startPromise, references };
            pending.set(key, acquisition);
            try {
                const lease = await startPromise;
                assertNotRetiring(key);
                return lease;
            } finally {
                if (pending.get(key) === acquisition) pending.delete(key);
            }
        },
        listTunnels: () => store.snapshot(),
        canUseTunnel(key, leaseId) {
            const stored = store.getByKey(key);
            return !retirements.has(key) && stored?.lease.leaseId === leaseId
                && stored.lease.status === 'ready' && stored.referenceCount > 0;
        },
        async releaseTunnel(leaseId) {
            const release = store.releaseByLeaseId(leaseId);
            if (!release?.released) return;
            if (retirements.has(release.stored.lease.key)) return;
            if (release.stored.nativeTunnelId) {
                try {
                    await stopNativeTunnel(release.stored.lease.key, release.stored.nativeTunnelId);
                    store.removeReleasedLease(leaseId);
                } catch (error) {
                    store.updateStatus(leaseId, 'failed');
                    throw error;
                }
                return;
            }
            store.removeReleasedLease(leaseId);
        },
        dispose,
        retireTunnel,
        markSuspended() {
            store.markSuspended();
            // The existing app-lifecycle owner suspends observation together
            // with lease publication. Native transports may remain allocated,
            // but no polling/timer stays active in the background.
            for (const nativeTunnelId of [...nativeSubscriptions.keys()]) {
                removeNativeSubscription(nativeTunnelId);
            }
        },
        async markForeground() {
            store.markForeground();
            for (const [key, pendingRetirement] of [...retirements]) {
                if (pendingRetirement) continue;
                try { await retireTunnel(key); }
                catch { log.log('[nativeLoopbackTunnel] Could not stop a retired endpoint'); }
            }
            for (const lease of store.snapshot().leases) {
                const stored = store.getByKey(lease.key);
                if (!stored || !stored.lease.localUrl || retirements.has(lease.key)) continue;
                if (stored.referenceCount === 0) {
                    if (pending.has(lease.key)) continue;
                    try { await retireTunnel(lease.key); }
                    catch { log.log('[nativeLoopbackTunnel] Could not stop a released endpoint'); }
                    continue;
                }
                const result = await runBoundedProbe(stored.lease.localUrl, stored.request);
                if (retirements.has(lease.key) || store.getByKey(lease.key)?.nativeTunnelId !== stored.nativeTunnelId) continue;
                if (result.ok) {
                    store.updateStatus(stored.lease.leaseId, 'ready');
                    store.clearRuntimeLimitations();
                    if (stored.nativeTunnelId) subscribeToNativeEvents(lease.key, stored.nativeTunnelId);
                    continue;
                }
                const limitation = input.limitationForProbeFailure?.(result.reason) ?? null;
                if (limitation) store.setRuntimeLimitation(limitation);
                store.updateStatus(stored.lease.leaseId, 'failed');
                await detachStoppedNativeTunnel(lease.key);
            }
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

import type { ExternalSessionAttachResponse } from '@happier-dev/protocol/sessions/external/daemonRpcV1';

type ViewerLeaseRequest = Readonly<{
    leaseId: string | null;
    cursor: string | null;
    signal: AbortSignal;
}>;

/** Keep the source Machine's viewer lease alive while a person is following it. */
export function createExternalSessionViewerLease(options: Readonly<{
    readCursor: () => string | null;
    attach: (request: ViewerLeaseRequest) => Promise<ExternalSessionAttachResponse>;
    detach: (leaseId: string) => Promise<void>;
    signal?: AbortSignal;
    onRenewalResult?: (result: ExternalSessionAttachResponse | Error) => void;
}>) {
    const lifetime = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, lifetime.signal]) : lifetime.signal;
    let leaseId: string | null = null;
    let expiry: number | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let requestedCursor: string | null = null;
    let attaching: Promise<ExternalSessionAttachResponse> | undefined;

    const clearRenewal = () => {
        clearTimeout(timeout);
        timeout = undefined;
    };

    async function attachLatest(): Promise<ExternalSessionAttachResponse> {
        for (;;) {
            signal.throwIfAborted();
            requestedCursor = options.readCursor();
            const result = await options.attach({ leaseId, cursor: requestedCursor, signal });
            if (signal.aborted) {
                if (result.ok) await options.detach(result.leaseId);
                signal.throwIfAborted();
            }
            if (!result.ok) return result;
            leaseId = result.leaseId;
            expiry = result.expiresAtMs;
            if (options.readCursor() === requestedCursor) return result;
        }
    }

    function scheduleRenewal() {
        if (signal.aborted || expiry === null) return;
        // A live viewer renews halfway through the remaining lifetime of the daemon's lease.
        const remainingMs = expiry - Date.now();
        if (remainingMs <= 0) return;
        timeout = setTimeout(() => {
            if (expiry !== null && Date.now() < expiry) void refresh();
        }, Math.ceil(remainingMs / 2));
    }

    function ensure(): Promise<ExternalSessionAttachResponse> {
        if (attaching) return attaching;
        clearRenewal();
        attaching = attachLatest().then(result => {
            if (result.ok || result.retryable !== false) scheduleRenewal();
            return result;
        }, error => {
            scheduleRenewal();
            throw error;
        }).finally(() => { attaching = undefined; });
        return attaching;
    }

    async function refresh() {
        try {
            const result = await ensure();
            if (!signal.aborted) options.onRenewalResult?.(result);
        } catch (error) {
            if (!signal.aborted) options.onRenewalResult?.(error instanceof Error ? error : new Error(String(error)));
        }
    }

    return {
        ensure,
        refresh,
        cursorChanged() {
            if (options.readCursor() !== requestedCursor) void refresh();
        },
        async dispose() {
            if (lifetime.signal.aborted) return;
            lifetime.abort();
            clearRenewal();
            if (!leaseId) return;
            await options.detach(leaseId);
        },
    };
}

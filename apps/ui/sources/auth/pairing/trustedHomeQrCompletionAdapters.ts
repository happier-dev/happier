import {
    AccountCompletionError,
    DirectHomeQrCompletionError,
    InvalidAccountCompletionTargetError,
    PresentUserApprovalRequiredError,
    type DirectHomeQrCompletionAdapters,
} from '@happier-dev/cli-common/homeEnrollment';

import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';

import { completeTrustedHomeQrPairingRequest, InvalidTrustedHomeQrRequestError } from '@/auth/pairing/completeTrustedHomeQrPairingRequest';
import type { LayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { pairingConsume, pairingStatus, type PairingCallTarget, type PairingStatus } from '@/sync/api/account/apiPairingAuth';
import { runVisibleQrPoll, waitForQrPollOrVisibilityChange } from '@/auth/flows/qrWait';
import { isRuntimeActive, waitForRuntimeActive } from '@/utils/runtime/isRuntimeActive';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';

async function withPairingRequestDeadline<T>(signal: AbortSignal, timeoutMs: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const deadline = new AbortController();
    const cancellation = mergeAbortSignals([signal, deadline.signal]);
    const timer = setTimeout(() => deadline.abort(Object.assign(new Error('Pairing request timed out'), { name: 'TimeoutError' })), timeoutMs);
    try { return await run(cancellation.signal); }
    finally {
        clearTimeout(timer);
        cancellation.dispose();
    }
}

export function waitForPairingPresentation(presentation: LayoutPresentationSignal, signal?: AbortSignal): Promise<boolean> {
    return new Promise(resolve => {
        const settle = (presented: boolean) => {
            unsubscribe();
            signal?.removeEventListener('abort', onAbort);
            resolve(presented);
        };
        const onAbort = () => settle(false);
        const onPresentation = () => { if (presentation.get()) settle(true); };
        const unsubscribe = presentation.subscribe(onPresentation);
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
        else onPresentation();
    });
}

/**
 * The UI's transport for the shared approver completion loop
 * (`runDirectHomeQrCompletion`): the trusted device polls, consumes and completes
 * one exact pairing row on `target`. Both approver surfaces — the Home-displayed
 * QR (`usePairingSession`) and a scanned requester QR — use these adapters, so a
 * Home response maps to the same lifecycle classification everywhere.
 */
export function createTrustedHomeQrCompletionAdapters(params: Readonly<{
    target: PairingCallTarget;
    layoutPresentation?: LayoutPresentationSignal;
    onStatus?: (status: PairingStatus) => void;
    /** The Home-authority commit is starting; the caller locks its surface. */
    onCompleting?: (requestedDeviceLabel: string | null) => void;
    onRetrying?: () => void;
}>): DirectHomeQrCompletionAdapters {
    const { target } = params;
    let pendingPresentation = params.layoutPresentation;
    const canPoll = () => isRuntimeActive() && (pendingPresentation?.get() ?? true);
    const waitForPollVisibility = (signal: AbortSignal) => {
        if (canPoll()) return undefined;
        return (async () => {
            while (!signal.aborted && !canPoll()) {
                if (!isRuntimeActive()) await waitForRuntimeActive(signal);
                else if (pendingPresentation) await waitForPairingPresentation(pendingPresentation, signal);
            }
        })();
    };
    return {
        now: Date.now,
        waitForPollVisibility,
        poll: async ({ pairId, signal, timeoutMs }) => {
            if (!canPoll()) return null;
            const result = await runVisibleQrPoll(
                requestSignal => pairingStatus({ pairId }, target, { signal: requestSignal }), Date.now() + timeoutMs, signal);
            if (!result) return null;
            if (result.ok) { params.onStatus?.(result.data); return { ok: true, status: result.data }; }
            if (result.reason === 'present_user_required') throw new PresentUserApprovalRequiredError();
            if (result.reason === 'not_found') return { ok: false, reason: 'not_found', status: result.status };
            if (result.reason === 'http_error' && (result.status === 0 || result.status === 408 || result.status === 429 || result.status >= 500)) return { ok: false, reason: 'transient', status: result.status };
            return { ok: false, reason: 'invalid', status: result.status };
        },
        consume: async ({ pairId, intent, signal, timeoutMs }) => {
            const result = await withPairingRequestDeadline(signal, timeoutMs,
                requestSignal => pairingConsume({ pairId, intent }, target, { signal: requestSignal }));
            if (result.ok) return { ok: true, outcome: 'cancelled' };
            return result.reason === 'already_decided'
                ? { ok: true, outcome: 'completion_won' }
                : { ok: false };
        },
        complete: async ({ context, requestedDeviceLabel, requesterPublicKey, signal }) => {
            // From here the admitted Home commit, including a retry of its reply, owns settlement.
            pendingPresentation = undefined;
            params.onCompleting?.(requestedDeviceLabel);
            try {
                return await completeTrustedHomeQrPairingRequest({
                    context: { ...context, target },
                    requesterPublicKey,
                    signal,
                });
            } catch (error) {
                if (error instanceof PresentUserApprovalRequiredError) throw error;
                if (error instanceof PairingContentRelinkRequiredError) {
                    throw new DirectHomeQrCompletionError('invalid', { cause: error });
                }
                if (error instanceof InvalidTrustedHomeQrRequestError || error instanceof InvalidAccountCompletionTargetError) {
                    throw new DirectHomeQrCompletionError('invalid');
                }
                if (error instanceof AccountCompletionError && error.retryable) {
                    params.onRetrying?.();
                    throw new DirectHomeQrCompletionError('retryable');
                }
                throw new DirectHomeQrCompletionError('failed');
            }
        },
        sleep: async (ms, signal) => {
            if (!await waitForQrPollOrVisibilityChange(true, ms, signal)) throw signal.reason;
        },
        close: target.close,
    };
}

import type { RpcAckResponseEmitter, RpcTargetSelectionResult } from "./_types";
import { selectRpcTarget } from "./rpcTargetSelection";
import type { SocketRpcAnsweringClientV1 } from '@happier-dev/protocol/socketRpc';

export async function waitForRpcTargetAvailability(params: Readonly<{
    graceMs: number | null;
    /** Existing authority revalidation cadence, only for admitted caller lifetimes. */
    pollMs: number;
    subscribeToAvailability: (listener: () => void) => () => void;
    signal?: AbortSignal;
    discoverTargets: () => Promise<RpcAckResponseEmitter[]>;
    excludedSocketId?: string;
    answeringClient?: SocketRpcAnsweringClientV1;
    /** Only accepted wake preparation extends discovery into its original caller's lifetime. */
    callerLifetime?: Readonly<{
        signal: AbortSignal;
        isCurrent(): Promise<boolean>;
        /** If supplied, currentness can change only after this notification or caller cancellation. */
        subscribeToChanges?(listener: () => void): () => void;
    }>;
}>): Promise<RpcTargetSelectionResult> {
    const signal = params.signal ?? params.callerLifetime?.signal;
    const lifetime = params.callerLifetime;
    const pollCurrentness = lifetime !== undefined && !lifetime.subscribeToChanges;
    const current = async () => !signal?.aborted && (!lifetime
        || !lifetime.signal.aborted && await lifetime.isCurrent() && !lifetime.signal.aborted);
    // Subscribe before the first census so an arrival during discovery cannot be lost.
    let changed = false;
    let currentnessChanged = false;
    let wake: (() => void) | undefined;
    const unsubscribe = params.subscribeToAvailability(() => { changed = true; wake?.(); });
    const unsubscribeCurrentness = lifetime?.subscribeToChanges?.(() => { currentnessChanged = true; wake?.(); });
    try {
        if (!await current()) return { type: 'not-available' };
        let selection = selectRpcTarget({
            targets: await params.discoverTargets(),
            excludedSocketId: params.excludedSocketId,
            answeringClient: params.answeringClient,
        });
        if (selection.type !== "not-available") {
            if (currentnessChanged && !await current()) return { type: 'not-available' };
            return selection;
        }

        if (!params.callerLifetime && params.graceMs !== null && params.graceMs <= 0) {
            return selection;
        }

        const deadline = params.graceMs === null ? null : Date.now() + params.graceMs;
        while (params.callerLifetime || deadline === null || Date.now() < deadline) {
            if (signal?.aborted) return { type: 'not-available' };
            if (!changed && !currentnessChanged) await new Promise<void>((resolve) => {
                const settle = () => {
                    if (timer !== null) clearTimeout(timer);
                    signal?.removeEventListener('abort', settle);
                    wake = undefined;
                    resolve();
                };
                // Callers without a change source keep their existing currentness cadence.
                const timer = pollCurrentness ? setTimeout(settle, params.pollMs)
                    : !lifetime && deadline !== null ? setTimeout(settle, Math.min(2_147_483_647, Math.max(0, deadline - Date.now()))) : null;
                wake = settle;
                signal?.addEventListener('abort', settle, { once: true });
                if (signal?.aborted || changed || currentnessChanged) settle();
            });
            currentnessChanged = false;
            if (!await current()) return { type: 'not-available' };
            if (!params.callerLifetime && deadline !== null && Date.now() >= deadline) break;
            if (!changed) continue;
            changed = false;
            selection = selectRpcTarget({
                targets: await params.discoverTargets(),
                excludedSocketId: params.excludedSocketId,
                answeringClient: params.answeringClient,
            });
            if (selection.type !== "not-available") {
                if (!await current()) return { type: 'not-available' };
                return selection;
            }
        }

        return selection;
    } finally {
        unsubscribeCurrentness?.();
        unsubscribe();
    }
}

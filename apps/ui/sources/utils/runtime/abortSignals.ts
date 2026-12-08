export {
    mergeAbortSignals,
    throwIfAborted,
} from '@happier-dev/plugin-sdk/async';
export type {
    MergedAbortSignals,
    RequiredMergedAbortSignals,
} from '@happier-dev/plugin-sdk/async';

export function createAbortedSignal(): AbortSignal {
    const controller = new AbortController();
    controller.abort();
    return controller.signal;
}

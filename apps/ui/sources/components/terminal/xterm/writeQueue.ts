import type { EmbeddedTerminalWriteOptions } from '../embedded/embeddedTerminalRendererHandle';

export type XtermWritePayload = string | Uint8Array;

export type XtermQueuedWrite = Readonly<{
    data: XtermWritePayload;
    byteLength: number;
    onComplete?: () => void;
    options?: EmbeddedTerminalWriteOptions;
}>;

export type XtermRejectedWrite = Readonly<{
    byteLength: number;
    pendingBytes: number;
    maxPendingBytes: number;
}>;

export type XtermWriteQueue = Readonly<{
    enqueue: (chunk: XtermQueuedWrite) => boolean;
    flush: () => void;
    clear: () => void;
}>;

export type CreateXtermWriteQueueParams = Readonly<{
    canWrite?: () => boolean;
    write: (data: XtermWritePayload, callback: () => void, options?: EmbeddedTerminalWriteOptions) => void;
    schedule: (flush: () => void) => void;
    maxPendingBytes: number;
    onReject?: (event: XtermRejectedWrite) => void;
    /** Coalesce consecutive buffered chunks of the same payload type and intent into one `write` call. */
    coalesce?: boolean;
}>;

export const DEFAULT_XTERM_MAX_PENDING_WRITE_BYTES = 4 * 1024 * 1024;

export function createXtermWriteQueue(params: CreateXtermWriteQueueParams): XtermWriteQueue {
    let pending: XtermQueuedWrite[] = [];
    let pendingHead = 0;
    let pendingBytes = 0;
    let isWriting = false;
    let epoch = 0;

    const dequeueOne = (): XtermQueuedWrite | undefined => {
        if (pendingHead >= pending.length) return undefined;
        const item = pending[pendingHead]!;
        pendingHead += 1;
        if (pendingHead >= pending.length) {
            pending = [];
            pendingHead = 0;
        } else if (pendingHead >= 64 && pendingHead * 2 >= pending.length) {
            pending = pending.slice(pendingHead);
            pendingHead = 0;
        }
        return item;
    };

    const dequeueBatch = (): Readonly<{
        data: XtermWritePayload;
        byteLength: number;
        options?: EmbeddedTerminalWriteOptions;
        completions: Array<() => void>;
    }> | undefined => {
        const first = dequeueOne();
        if (!first) return undefined;
        const completions: Array<() => void> = first.onComplete ? [first.onComplete] : [];
        if (params.coalesce !== true || pendingHead >= pending.length) {
            return { data: first.data, byteLength: first.byteLength, options: first.options, completions };
        }

        const firstIsString = typeof first.data === 'string';
        const firstIntent = first.options?.intent;
        const batch: XtermQueuedWrite[] = [first];
        let totalBytes = first.byteLength;

        while (pendingHead < pending.length) {
            const candidate = pending[pendingHead]!;
            if ((typeof candidate.data === 'string') !== firstIsString) break;
            if (candidate.options?.intent !== firstIntent) break;
            dequeueOne();
            batch.push(candidate);
            totalBytes += candidate.byteLength;
            if (candidate.onComplete) completions.push(candidate.onComplete);
        }

        if (batch.length === 1) {
            return { data: first.data, byteLength: first.byteLength, options: first.options, completions };
        }

        if (firstIsString) {
            const parts = new Array<string>(batch.length);
            for (let i = 0; i < batch.length; i += 1) {
                parts[i] = batch[i]!.data as string;
            }
            return { data: parts.join(''), byteLength: totalBytes, options: first.options, completions };
        }

        let mergedLength = 0;
        for (let i = 0; i < batch.length; i += 1) {
            mergedLength += (batch[i]!.data as Uint8Array).byteLength;
        }
        const merged = new Uint8Array(mergedLength);
        let offset = 0;
        for (let i = 0; i < batch.length; i += 1) {
            const chunk = batch[i]!.data as Uint8Array;
            merged.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return { data: merged, byteLength: totalBytes, options: first.options, completions };
    };

    const flush = () => {
        if (isWriting) return;
        if (params.canWrite && !params.canWrite()) return;
        const next = dequeueBatch();
        if (!next) return;

        pendingBytes = Math.max(0, pendingBytes - next.byteLength);
        isWriting = true;
        const writeEpoch = epoch;
        const complete = () => {
            if (writeEpoch !== epoch) return;
            isWriting = false;
            for (const onComplete of next.completions) onComplete();
            if (pendingHead < pending.length) {
                flush();
            }
        };
        let submitting = true;
        params.write(next.data, () => {
            // xterm parses the first echo after user input synchronously. Let the
            // caller install its queued receipt before delivering its completion.
            if (submitting) queueMicrotask(complete);
            else complete();
        }, next.options);
        submitting = false;
    };

    return {
        enqueue: (chunk) => {
            if (chunk.byteLength <= 0) return true;
            if (pendingBytes + chunk.byteLength > params.maxPendingBytes) {
                params.onReject?.({
                    byteLength: chunk.byteLength,
                    pendingBytes,
                    maxPendingBytes: params.maxPendingBytes,
                });
                return false;
            }

            pending.push(chunk);
            pendingBytes += chunk.byteLength;
            params.schedule(flush);
            return true;
        },
        flush,
        clear: () => {
            pending = [];
            pendingHead = 0;
            pendingBytes = 0;
            isWriting = false;
            epoch += 1;
        },
    };
}

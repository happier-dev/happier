/** @moduleRealm daemon */

import { isAgentExternalSessionsResultWithinByteBudget } from '../../externalSessions.js';

/** Fit a contiguous page while retaining the item closest to the requested boundary. */
export async function fitAgentExternalSessionsTranscriptPage<T>(input: Readonly<{
    start: number;
    end: number;
    direction: 'older' | 'newer';
    maxSerializedBytes?: number;
    build: (start: number, end: number) => T | Promise<T>;
    /** Avoid materializing expensive cursors for ranges whose items already exhaust the budget. */
    sizeHint?: Readonly<{ emptyEnvelopeBytes: number; itemAt: (index: number) => unknown }>;
}>): Promise<T | undefined> {
    let { start, end } = input;
    const older = input.direction === 'older';

    if (input.sizeHint && input.maxSerializedBytes !== undefined && end - start > 1) {
        const { itemAt, emptyEnvelopeBytes } = input.sizeHint;
        const count = end - start;
        const itemSize = (offset: number) =>
            Buffer.byteLength(JSON.stringify(itemAt(older ? end - 1 - offset : start + offset)));
        let estimatedBytes = emptyEnvelopeBytes + itemSize(0);
        let kept = 1;
        if (estimatedBytes <= input.maxSerializedBytes) {
            while (kept < count) {
                const nextBytes = estimatedBytes + 1 + itemSize(kept);
                if (nextBytes > input.maxSerializedBytes) break;
                estimatedBytes = nextBytes;
                kept += 1;
            }
        }
        if (older) start = end - kept;
        else end = start + kept;
    }

    const initialValue = await input.build(start, end);
    if (isAgentExternalSessionsResultWithinByteBudget({ ok: true, value: initialValue }, input.maxSerializedBytes)) {
        return initialValue;
    }

    const maxCount = end - start;
    if (maxCount <= 1) return undefined;

    const tryCount = async (count: number): Promise<Readonly<{ value: T }> | undefined> => {
        const value = older
            ? await input.build(end - count, end)
            : await input.build(start, start + count);
        return isAgentExternalSessionsResultWithinByteBudget({ ok: true, value }, input.maxSerializedBytes)
            ? { value }
            : undefined;
    };

    let low = 0;
    let high = maxCount;
    let best: Readonly<{ value: T }> | undefined;
    if (input.sizeHint) {
        let step = 1;
        while (high > 1) {
            const candidate = Math.max(1, high - step);
            const fitted = await tryCount(candidate);
            if (fitted !== undefined) {
                low = candidate;
                best = fitted;
                break;
            }
            high = candidate;
            step *= 2;
        }
        if (best === undefined) return undefined;
    }

    while (low + 1 < high) {
        const mid = low + Math.floor((high - low) / 2);
        const fitted = await tryCount(mid);
        if (fitted !== undefined) {
            low = mid;
            best = fitted;
        } else {
            high = mid;
        }
    }
    return best?.value;
}

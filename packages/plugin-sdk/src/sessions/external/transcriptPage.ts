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
    const trim = () => {
        if (input.direction === 'older') start += 1;
        else end -= 1;
    };

    if (input.sizeHint && input.maxSerializedBytes !== undefined && end - start > 1) {
        const { itemAt, emptyEnvelopeBytes } = input.sizeHint;
        const initialStart = start;
        const sizes = Array.from({ length: end - start }, (_, index) =>
            Buffer.byteLength(JSON.stringify(itemAt(initialStart + index))));
        let estimatedBytes = emptyEnvelopeBytes + end - start - 1
            + sizes.reduce((total, size) => total + size, 0);
        while (end - start > 1 && estimatedBytes > input.maxSerializedBytes) {
            const edge = input.direction === 'older' ? start : end - 1;
            estimatedBytes -= sizes[edge - initialStart]! + 1;
            trim();
        }
    }

    for (;;) {
        const value = await input.build(start, end);
        if (isAgentExternalSessionsResultWithinByteBudget({ ok: true, value }, input.maxSerializedBytes)) return value;
        if (end - start <= 1) return undefined;
        trim();
    }
}

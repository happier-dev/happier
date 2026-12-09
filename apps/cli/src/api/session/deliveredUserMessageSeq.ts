import type { Metadata } from '../types';

function normalizeUserMessageSeqList(values: readonly unknown[] | null | undefined): number[] {
    if (!values || values.length === 0) return [];
    const seen = new Set<number>();
    const normalized: number[] = [];
    let sorted = true;
    let prev = -1;
    for (let i = 0; i < values.length; i += 1) {
        const value = values[i];
        if (!Number.isSafeInteger(value) || (value as number) < 0) continue;
        const seq = value as number;
        if (seen.has(seq)) continue;
        seen.add(seq);
        if (seq < prev) sorted = false;
        prev = seq;
        normalized.push(seq);
    }
    if (!sorted) normalized.sort((a, b) => a - b);
    return normalized;
}

/**
 * Locally consumed user rows: exact user-row seqs completed by the CLI host without provider
 * custody, such as slash commands handled at the prompt-loop chokepoint. This is deliberately not
 * a scalar watermark because local completion does not imply provider acceptance for neighboring
 * rows.
 */
export function readLocallyConsumedUserMessageSeqsV1(
    metadata: Readonly<Record<string, unknown>> | null | undefined,
): number[] {
    const value = metadata?.locallyConsumedUserMessageSeqsV1;
    return Array.isArray(value) ? normalizeUserMessageSeqList(value) : [];
}

export function mergeLocallyConsumedUserMessageSeqsV1(
    metadata: Metadata,
    seqs: readonly number[],
): Readonly<{ changed: boolean; metadata: Metadata }> {
    if (seqs.length === 0) return { changed: false, metadata };
    let hasValidIncoming = false;
    for (let i = 0; i < seqs.length; i += 1) {
        const seq = seqs[i];
        if (Number.isSafeInteger(seq) && seq >= 0) {
            hasValidIncoming = true;
            break;
        }
    }
    if (!hasValidIncoming) return { changed: false, metadata };

    const rawExisting = (metadata as unknown as Record<string, unknown>)?.locallyConsumedUserMessageSeqsV1;
    const seen = new Set<number>();
    const merged: number[] = [];
    let sorted = true;
    let prev = -1;
    if (Array.isArray(rawExisting)) {
        for (let i = 0; i < rawExisting.length; i += 1) {
            const value = rawExisting[i];
            if (!Number.isSafeInteger(value) || (value as number) < 0) continue;
            const seq = value as number;
            if (seen.has(seq)) continue;
            seen.add(seq);
            if (seq < prev) sorted = false;
            prev = seq;
            merged.push(seq);
        }
    }

    let added = false;
    for (let i = 0; i < seqs.length; i += 1) {
        const seq = seqs[i];
        if (!Number.isSafeInteger(seq) || seq < 0 || seen.has(seq)) continue;
        seen.add(seq);
        added = true;
        if (seq < prev) sorted = false;
        prev = seq;
        merged.push(seq);
    }

    if (!added) return { changed: false, metadata };
    if (!sorted) merged.sort((a, b) => a - b);
    return { changed: true, metadata: { ...metadata, locallyConsumedUserMessageSeqsV1: merged } };
}

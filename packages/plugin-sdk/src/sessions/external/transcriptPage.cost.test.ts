import { describe, expect, it, vi } from 'vitest';
import { fitAgentExternalSessionsTranscriptPage } from './index.public.js';

type RealisticTranscriptMessage = Readonly<
    | {
        role: 'user';
        content: Readonly<{ type: 'text'; text: string }>;
        meta: Readonly<{ seq: number; label: string }>;
    }
    | {
        role: 'agent';
        content: Readonly<{
            type: 'acp';
            agentId: 'codex';
            data: Readonly<{
                type: 'message';
                text: string;
                excerpt: string;
            }>;
        }>;
        meta: Readonly<{ seq: number; label: string }>;
    }
>;

function makeRealisticMessages(count: number): readonly RealisticTranscriptMessage[] {
    const unicodeSnippets = [
        'café résumé naïve — "quoted"\nline2',
        '日本語テスト・境界値検証：バイト長≠文字数',
        '🚀🔥 multi-byte UTF-8 emojis & box ───│┌┐└┘',
        'Überprüfung: 100% deterministic JSON escaping \\t\\n',
    ] as const;

    return Array.from({ length: count }, (_, index): RealisticTranscriptMessage => {
        const snippet = unicodeSnippets[index % unicodeSnippets.length]!;
        const padLength = 900 + ((index * 137) % 700);
        if (index % 2 === 0) {
            return {
                role: 'user',
                content: {
                    type: 'text',
                    text: `User prompt #${index}: ${snippet} | ${'u'.repeat(padLength)}`,
                },
                meta: { seq: index + 1, label: `turn-${String(index).padStart(3, '0')}` },
            };
        }
        return {
            role: 'agent',
            content: {
                type: 'acp',
                agentId: 'codex',
                data: {
                    type: 'message',
                    text: `Assistant response #${index}: ${snippet} | ${'a'.repeat(padLength)}`,
                    excerpt: `diff --git a/file_${index}.ts b/file_${index}.ts\n+${snippet}`,
                },
            },
            meta: { seq: index + 1, label: `turn-${String(index).padStart(3, '0')}` },
        };
    });
}

const fixedCursor = (start: number, end: number) =>
    `v1:${String(start).padStart(3, '0')}:${String(end).padStart(3, '0')}`;

const serializedEnvelopeJson = (value: unknown): string => JSON.stringify({ ok: true, value });

const serializedEnvelopeBytes = (value: unknown): number =>
    Buffer.byteLength(serializedEnvelopeJson(value), 'utf8');

/** Reference linear trim preserving exact origin/v0.3 semantics for equivalence proofs. */
async function referenceLinearFit<T>(input: Readonly<{
    start: number;
    end: number;
    direction: 'older' | 'newer';
    maxSerializedBytes?: number;
    build: (start: number, end: number) => T | Promise<T>;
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
            Buffer.byteLength(JSON.stringify(itemAt(initialStart + index)), 'utf8'));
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
        if (
            input.maxSerializedBytes === undefined
            || serializedEnvelopeBytes(value) <= input.maxSerializedBytes
        ) {
            return value;
        }
        if (end - start <= 1) return undefined;
        trim();
    }
}

async function measureStringifyWork<T>(fn: () => Promise<T>): Promise<Readonly<{
    value: T;
    stringifyCalls: number;
    totalSerializedBytes: number;
}>> {
    const originalStringify = JSON.stringify;
    let stringifyCalls = 0;
    let totalSerializedBytes = 0;
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation(
        ((...args: unknown[]) => {
            const out = Reflect.apply(originalStringify, JSON, args) as string | undefined;
            stringifyCalls += 1;
            if (typeof out === 'string') {
                totalSerializedBytes += Buffer.byteLength(out, 'utf8');
            }
            return out;
        }) as typeof JSON.stringify,
    );
    try {
        const value = await fn();
        return { value, stringifyCalls, totalSerializedBytes };
    } finally {
        spy.mockRestore();
    }
}

const ITEM_COUNT = 200;
const REALISTIC_200_MESSAGES = makeRealisticMessages(ITEM_COUNT);

const buildRealistic200Page = (start: number, end: number) => ({
    items: REALISTIC_200_MESSAGES.slice(start, end),
    nextCursor: fixedCursor(start, end),
    hasMore: start > 0 || end < ITEM_COUNT,
});

const REALISTIC_200_EMPTY_ENVELOPE_BYTES = serializedEnvelopeBytes({
    items: [],
    nextCursor: fixedCursor(0, 0),
    hasMore: true,
});

describe('fitAgentExternalSessionsTranscriptPage equivalence & cost contracts', () => {
    it('matches reference linear trim byte-for-byte at exact byte boundaries in both directions across ACP and orderedChatBlobs shapes', async () => {
        const messages = makeRealisticMessages(20);
        const total = messages.length;

        const buildAcpReplayPage = (start: number, end: number) => {
            const selected = messages.slice(start, end);
            const partial = selected.filter((_, offset) => (start + offset) % 7 === 0).length;
            return {
                outcome: 'advanced' as const,
                items: selected,
                nextCursor: `v1:acp-boundary:${start}:${end}`,
                boundary: 'acp-boundary',
                hasMore: start > 0 || end < total,
                ...(partial > 0 ? {
                    diagnostics: [{
                        code: 'unsupported_native_record' as const,
                        severity: 'required' as const,
                        count: partial,
                        positions: [] as const,
                    }],
                } : {}),
            };
        };

        const buildOrderedBlobPage = (start: number, end: number) => ({
            items: messages.slice(start, end),
            nextCursor: fixedCursor(start, end),
            hasMore: start > 0 || end < total,
            recordsRead: end - start,
        });

        const exactBlobEmptyBytes = serializedEnvelopeBytes({
            items: [],
            nextCursor: fixedCursor(0, 0),
            hasMore: true,
            recordsRead: 5,
        });

        const boundaryTargets = [1, 5, total] as const;
        const byteDeltas = [-1, 0, 1] as const;
        const directions = ['newer', 'older'] as const;

        // 1. ACP replay page shape (omits sizeHint; variable diagnostics & cursor width).
        for (const direction of directions) {
            for (const targetCount of boundaryTargets) {
                const targetStart = direction === 'older' ? total - targetCount : 0;
                const targetEnd = direction === 'older' ? total : targetCount;
                const targetBytes = serializedEnvelopeBytes(buildAcpReplayPage(targetStart, targetEnd));

                for (const delta of byteDeltas) {
                    const maxSerializedBytes = targetBytes + delta;
                    const reference = await referenceLinearFit({
                        start: 0,
                        end: total,
                        direction,
                        maxSerializedBytes,
                        build: buildAcpReplayPage,
                    });
                    const optimized = await fitAgentExternalSessionsTranscriptPage({
                        start: 0,
                        end: total,
                        direction,
                        maxSerializedBytes,
                        build: buildAcpReplayPage,
                    });

                    if (reference === undefined) {
                        expect(optimized).toBeUndefined();
                    } else {
                        expect(optimized).toEqual(reference);
                        expect(serializedEnvelopeJson(optimized)).toBe(serializedEnvelopeJson(reference));
                        expect(serializedEnvelopeBytes(optimized)).toBe(serializedEnvelopeBytes(reference));
                        expect(serializedEnvelopeBytes(optimized)).toBeLessThanOrEqual(maxSerializedBytes);
                    }
                    if (targetCount === 1 && delta === -1) {
                        expect(optimized).toBeUndefined();
                    }
                }
            }
        }

        // 2. orderedChatBlobs / plugin page shape across all 5 sizeHint regimes in both directions.
        const sizeHintModes = [
            { name: 'omitted', sizeHint: undefined },
            { name: 'exact', sizeHint: { emptyEnvelopeBytes: exactBlobEmptyBytes, itemAt: (i: number) => messages[i] } },
            { name: 'underestimated-1', sizeHint: { emptyEnvelopeBytes: exactBlobEmptyBytes - 1, itemAt: (i: number) => messages[i] } },
            { name: 'underestimated-50', sizeHint: { emptyEnvelopeBytes: exactBlobEmptyBytes - 50, itemAt: (i: number) => messages[i] } },
            { name: 'overestimated', sizeHint: { emptyEnvelopeBytes: exactBlobEmptyBytes + 64, itemAt: (i: number) => messages[i] } },
        ] as const;

        for (const direction of directions) {
            for (const mode of sizeHintModes) {
                for (const targetCount of boundaryTargets) {
                    const targetStart = direction === 'older' ? total - targetCount : 0;
                    const targetEnd = direction === 'older' ? total : targetCount;
                    const targetBytes = serializedEnvelopeBytes(buildOrderedBlobPage(targetStart, targetEnd));

                    for (const delta of byteDeltas) {
                        const maxSerializedBytes = targetBytes + delta;
                        const reference = await referenceLinearFit({
                            start: 0,
                            end: total,
                            direction,
                            maxSerializedBytes,
                            sizeHint: mode.sizeHint,
                            build: buildOrderedBlobPage,
                        });
                        const optimized = await fitAgentExternalSessionsTranscriptPage({
                            start: 0,
                            end: total,
                            direction,
                            maxSerializedBytes,
                            sizeHint: mode.sizeHint,
                            build: buildOrderedBlobPage,
                        });

                        if (reference === undefined) {
                            expect(optimized).toBeUndefined();
                        } else {
                            expect(optimized).toEqual(reference);
                            expect(serializedEnvelopeJson(optimized)).toBe(serializedEnvelopeJson(reference));
                            expect(serializedEnvelopeBytes(optimized)).toBe(serializedEnvelopeBytes(reference));
                            expect(serializedEnvelopeBytes(optimized)).toBeLessThanOrEqual(maxSerializedBytes);
                        }
                        if (targetCount === 1 && delta === -1) {
                            expect(optimized).toBeUndefined();
                        }
                    }
                }
            }
        }
    });

    it('matches bytes with bounded itemAt, build, and JSON.stringify work on a 200-message page with sizeHint', async () => {
        for (const direction of ['newer', 'older'] as const) {
            const expectedStart = direction === 'older' ? ITEM_COUNT - 5 : 0;
            const expectedEnd = direction === 'older' ? ITEM_COUNT : 5;
            const expectedPage = buildRealistic200Page(expectedStart, expectedEnd);
            const expectedBytes = serializedEnvelopeBytes(expectedPage);

            let itemAtCalls = 0;
            let buildCalls = 0;
            const measured = await measureStringifyWork(() =>
                fitAgentExternalSessionsTranscriptPage({
                    start: 0,
                    end: ITEM_COUNT,
                    direction,
                    maxSerializedBytes: expectedBytes,
                    sizeHint: {
                        emptyEnvelopeBytes: REALISTIC_200_EMPTY_ENVELOPE_BYTES,
                        itemAt: (index) => {
                            itemAtCalls += 1;
                            return REALISTIC_200_MESSAGES[index];
                        },
                    },
                    build: (start, end) => {
                        buildCalls += 1;
                        return buildRealistic200Page(start, end);
                    },
                }));

            expect(measured.value).toEqual(expectedPage);
            expect(serializedEnvelopeBytes(measured.value)).toBe(expectedBytes);
            expect(buildCalls).toBe(1);
            // Boundary-first accumulation probes only the 5 kept items + 1st overflowing item (6 vs 200).
            expect(itemAtCalls).toBe(6);
            // 6 sizeHint item stringifies + 1 final envelope budget check = 7 (vs 201 on linear scan).
            expect(measured.stringifyCalls).toBe(7);

            // Anchored single-item overflow stops after probing only the sole anchored item (1 vs 200).
            const anchorStart = direction === 'older' ? ITEM_COUNT - 1 : 0;
            const anchorEnd = direction === 'older' ? ITEM_COUNT : 1;
            let anchoredItemAtCalls = 0;
            let anchoredBuildCalls = 0;
            const anchoredOverflowLimit = serializedEnvelopeBytes(buildRealistic200Page(anchorStart, anchorEnd)) - 1;
            const overflowMeasured = await measureStringifyWork(() =>
                fitAgentExternalSessionsTranscriptPage({
                    start: 0,
                    end: ITEM_COUNT,
                    direction,
                    maxSerializedBytes: anchoredOverflowLimit,
                    sizeHint: {
                        emptyEnvelopeBytes: REALISTIC_200_EMPTY_ENVELOPE_BYTES,
                        itemAt: (index) => {
                            anchoredItemAtCalls += 1;
                            return REALISTIC_200_MESSAGES[index];
                        },
                    },
                    build: (start, end) => {
                        anchoredBuildCalls += 1;
                        return buildRealistic200Page(start, end);
                    },
                }));

            expect(overflowMeasured.value).toBeUndefined();
            expect(anchoredBuildCalls).toBe(1);
            expect(anchoredItemAtCalls).toBe(1);
            expect(overflowMeasured.stringifyCalls).toBe(2);
        }
    });

    it('matches bytes in O(log N) build and JSON.stringify calls on a 200-message page when sizeHint is omitted', async () => {
        for (const direction of ['newer', 'older'] as const) {
            const expectedStart = direction === 'older' ? ITEM_COUNT - 5 : 0;
            const expectedEnd = direction === 'older' ? ITEM_COUNT : 5;
            const expectedPage = buildRealistic200Page(expectedStart, expectedEnd);
            const expectedBytes = serializedEnvelopeBytes(expectedPage);

            const referenceWork = await measureStringifyWork(() =>
                referenceLinearFit({
                    start: 0,
                    end: ITEM_COUNT,
                    direction,
                    maxSerializedBytes: expectedBytes,
                    build: buildRealistic200Page,
                }));

            let buildCalls = 0;
            const optimizedWork = await measureStringifyWork(() =>
                fitAgentExternalSessionsTranscriptPage({
                    start: 0,
                    end: ITEM_COUNT,
                    direction,
                    maxSerializedBytes: expectedBytes,
                    build: (start, end) => {
                        buildCalls += 1;
                        return buildRealistic200Page(start, end);
                    },
                }));

            expect(optimizedWork.value).toEqual(referenceWork.value);
            expect(serializedEnvelopeBytes(optimizedWork.value)).toBe(expectedBytes);
            expect(serializedEnvelopeBytes(referenceWork.value)).toBe(expectedBytes);
            // Binary search over [1, 199] takes 9 build/stringify calls instead of 196 linear trims.
            expect(buildCalls).toBeLessThanOrEqual(10);
            expect(optimizedWork.stringifyCalls).toBe(buildCalls);
            expect(referenceWork.stringifyCalls).toBe(196);
            // Eliminates O(N^2) serialized-byte blowup (~50x fewer bytes stringified).
            expect(optimizedWork.totalSerializedBytes).toBeLessThan(referenceWork.totalSerializedBytes / 10);

            const anchorStart = direction === 'older' ? ITEM_COUNT - 1 : 0;
            const anchorEnd = direction === 'older' ? ITEM_COUNT : 1;
            let unsendableBuildCalls = 0;
            const unsendableLimit = serializedEnvelopeBytes(buildRealistic200Page(anchorStart, anchorEnd)) - 1;
            const unsendableWork = await measureStringifyWork(() =>
                fitAgentExternalSessionsTranscriptPage({
                    start: 0,
                    end: ITEM_COUNT,
                    direction,
                    maxSerializedBytes: unsendableLimit,
                    build: (start, end) => {
                        unsendableBuildCalls += 1;
                        return buildRealistic200Page(start, end);
                    },
                }));

            expect(unsendableWork.value).toBeUndefined();
            expect(unsendableBuildCalls).toBeLessThanOrEqual(10);
            expect(unsendableWork.stringifyCalls).toBe(unsendableBuildCalls);
        }
    });

    it('keeps near-boundary sizeHint misses O(1) and large envelope underestimates O(log N) in both directions', async () => {
        for (const direction of ['newer', 'older'] as const) {
            const expected5Start = direction === 'older' ? ITEM_COUNT - 5 : 0;
            const expected5End = direction === 'older' ? ITEM_COUNT : 5;
            const expected6Start = direction === 'older' ? ITEM_COUNT - 6 : 0;
            const expected6End = direction === 'older' ? ITEM_COUNT : 6;
            const expected5 = buildRealistic200Page(expected5Start, expected5End);
            const expected5Bytes = serializedEnvelopeBytes(expected5);
            const missBudget = serializedEnvelopeBytes(buildRealistic200Page(expected6Start, expected6End)) - 1;

            // Off-by-1-byte emptyEnvelopeBytes underestimate causes sizeHint to pick 6 items at maxBytes - 1;
            // galloping settles back to 5 items in exact 2 build calls and 7 itemAt probes.
            let nearItemAtCalls = 0;
            let nearBuildCalls = 0;
            const nearWork = await measureStringifyWork(() =>
                fitAgentExternalSessionsTranscriptPage({
                    start: 0,
                    end: ITEM_COUNT,
                    direction,
                    maxSerializedBytes: missBudget,
                    sizeHint: {
                        emptyEnvelopeBytes: REALISTIC_200_EMPTY_ENVELOPE_BYTES - 1,
                        itemAt: (index) => {
                            nearItemAtCalls += 1;
                            return REALISTIC_200_MESSAGES[index];
                        },
                    },
                    build: (start, end) => {
                        nearBuildCalls += 1;
                        return buildRealistic200Page(start, end);
                    },
                }));

            expect(nearWork.value).toEqual(expected5);
            expect(serializedEnvelopeBytes(nearWork.value)).toBe(expected5Bytes);
            expect(nearBuildCalls).toBe(2);
            expect(nearItemAtCalls).toBe(7);
            expect(nearWork.stringifyCalls).toBe(9);

            // Large envelope underestimate (120 KiB extra envelope overhead) must still converge in O(log N).
            const extraEnvelope = 'z'.repeat(120_000);
            const heavyBuild = (start: number, end: number) => ({
                items: REALISTIC_200_MESSAGES.slice(start, end),
                nextCursor: fixedCursor(start, end),
                hasMore: start > 0 || end < ITEM_COUNT,
                extraEnvelope,
            });
            const heavyExpected = heavyBuild(expected5Start, expected5End);
            const heavyBudget = serializedEnvelopeBytes(heavyExpected);
            let heavyBuildCalls = 0;
            const heavyWork = await measureStringifyWork(() =>
                fitAgentExternalSessionsTranscriptPage({
                    start: 0,
                    end: ITEM_COUNT,
                    direction,
                    maxSerializedBytes: heavyBudget,
                    sizeHint: {
                        emptyEnvelopeBytes: 0,
                        itemAt: (index) => REALISTIC_200_MESSAGES[index],
                    },
                    build: (start, end) => {
                        heavyBuildCalls += 1;
                        return heavyBuild(start, end);
                    },
                }));

            expect(heavyWork.value).toEqual(heavyExpected);
            expect(serializedEnvelopeBytes(heavyWork.value)).toBe(heavyBudget);
            expect(heavyBuildCalls).toBeLessThanOrEqual(18);
        }
    });
});

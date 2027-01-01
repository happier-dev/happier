import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';

import { readSnapshotMasking, snapshotTextMasker } from './snapshotMasking';
import { createSnapshotMaskingFixture } from './snapshotMasking.testkit';

function buildNestedCssMaskedCensus(subtreeCount: number, depthPerSubtree: number) {
    const strings = ['#document', '', 'DIV', '#text', 'disc', 'none'];
    const intern = (value: string) => {
        strings.push(value);
        return strings.length - 1;
    };
    const parentIndex = [-1];
    const backendNodeId = [0];
    const nodeName = [0];
    const nodeValue = [1];
    const attributes: number[][] = [[]];
    const layoutNodeIndex = [0];
    const layoutStyles: number[][] = [[]];
    const leafTokens: string[] = [];

    for (let s = 0; s < subtreeCount; s += 1) {
        let parent = 0;
        for (let d = 0; d < depthPerSubtree; d += 1) {
            const elemIdx = nodeName.length;
            parentIndex.push(parent);
            backendNodeId.push(elemIdx);
            nodeName.push(2);
            nodeValue.push(1);
            attributes.push([]);
            layoutNodeIndex.push(elemIdx);
            layoutStyles.push([d === 0 ? 4 : 5]);

            const textIdx = nodeName.length;
            const token = `secret-s${s}-d${d}-tok`;
            leafTokens.push(token);
            parentIndex.push(elemIdx);
            backendNodeId.push(textIdx);
            nodeName.push(3);
            nodeValue.push(intern(token));
            attributes.push([]);
            parent = elemIdx;
        }
    }

    return {
        census: {
            strings,
            documents: [{
                nodes: { parentIndex, backendNodeId, nodeName, nodeValue, attributes },
                layout: { nodeIndex: layoutNodeIndex, styles: layoutStyles },
            }],
        },
        leafTokens,
    };
}

function buildFlatPublicCensus(nodeCount: number) {
    const strings = ['#document', '', 'DIV', '#text', 'none', 'class', 'row', 'public text'];
    const parentIndex = [-1];
    const backendNodeId = [0];
    const nodeName = [0];
    const nodeValue = [1];
    const attributes: number[][] = [[]];
    const layoutNodeIndex = [0];
    const layoutStyles: number[][] = [[]];
    for (let i = 1; i < nodeCount; i += 1) {
        parentIndex.push(0);
        backendNodeId.push(i);
        nodeName.push(i % 2 === 1 ? 2 : 3);
        nodeValue.push(i % 2 === 1 ? 1 : 7);
        attributes.push(i % 2 === 1 ? [5, 6] : []);
        if (i % 2 === 1) {
            layoutNodeIndex.push(i);
            layoutStyles.push([4]);
        }
    }
    return {
        strings,
        documents: [{
            nodes: { parentIndex, backendNodeId, nodeName, nodeValue, attributes },
            layout: { nodeIndex: layoutNodeIndex, styles: layoutStyles },
        }],
    };
}

describe('snapshotMasking crash resistance, cost contract, and privacy semantics', () => {
    it('does not crash V8 RegExp or explode O(K*depth) on deep nested CSS-masked subtrees (N=10,000 nodes)', () => {
        // 50 subtrees * 100 depth * 2 nodes/level = 10,001 nodes (matches W38-A live crash repro)
        const { census, leafTokens } = buildNestedCssMaskedCensus(50, 100);
        const t0 = performance.now();
        const masking = readSnapshotMasking(census);
        const mask = snapshotTextMasker(masking);
        const sample = `Public prefix ${leafTokens[0]} middle ${leafTokens[2500]} end ${leafTokens[4999]} tail`;
        const redacted = mask(sample);
        const elapsedMs = performance.now() - t0;

        expect(masking.hasSensitiveFields).toBe(true);
        expect(redacted).toBe('Public prefix [MASKED] middle [MASKED] end [MASKED] tail');
        expect(redacted).not.toContain(leafTokens[0]!);
        expect(redacted).not.toContain(leafTokens[2500]!);
        expect(redacted).not.toContain(leafTokens[4999]!);

        // Cost contract: total value characters must scale linearly O(total leaf chars),
        // not quadratically O(K * depth) across every intermediate ancestor.
        const totalLeafChars = leafTokens.reduce((sum, token) => sum + token.length, 0);
        const totalValueChars = masking.values.reduce((sum, value) => sum + value.length, 0);
        expect(totalValueChars).toBeLessThan(totalLeafChars * 4);
        // Log live metric for verification
        console.log(`[w39a-metric] snapshotMasking nested N=10001: ${elapsedMs.toFixed(2)}ms, values=${masking.values.length}, totalValueChars=${totalValueChars} (leafChars=${totalLeafChars})`);
    });

    it('handles >250KB single secret values and 10,000 distinct secrets without RegExp overflow or [MASKED] re-masking', () => {
        const hugeSecret = 'H'.repeat(260_000);
        const distinctSecrets = Array.from({ length: 10_000 }, (_, i) => `val-${i.toString(36)}-secret-token`);
        const values = [hugeSecret, 'ASK', 'MASK', ...distinctSecrets].sort();
        const mask = snapshotTextMasker({
            hasSensitiveFields: true,
            hasSensitiveScreenshotContent: true,
            values,
            sensitiveBackendNodeIds: new Set(),
            editableBackendNodeIds: new Map(),
        });

        const input = `start ${hugeSecret} mid ${distinctSecrets[0]} and ${distinctSecrets[9999]} end`;
        const output = mask(input);
        expect(output).toBe('start [MASKED] mid [MASKED] and [MASKED] end');
        expect(output).not.toContain('[M[MASKED]');
        expect(output).not.toContain(hugeSecret);
        expect(output).not.toContain(distinctSecrets[0]!);
        expect(output).not.toContain(distinctSecrets[9999]!);
    });

    it('preserves split inline whitespace masking, normalization, editable/contenteditable, and overlapping secrets', () => {
        // Split inline text inside CSS-masked span: <b>12</b> <b>34</b>
        const strings = ['#document', '', 'SPAN', 'B', '#text', 'disc', 'none', '12', ' ', '34'];
        const splitCensus = {
            strings,
            documents: [{
                nodes: {
                    parentIndex: [-1, 0, 1, 2, 1, 1, 5],
                    backendNodeId: [0, 1, 2, 3, 4, 5, 6],
                    nodeName: [0, 2, 3, 4, 4, 3, 4],
                    nodeValue: [1, 1, 1, 7, 8, 1, 9],
                    attributes: [[], [], [], [], [], [], []],
                },
                layout: {
                    nodeIndex: [0, 1, 2, 5],
                    styles: [[], [5], [6], [6]],
                },
            }],
        };
        const splitMasking = readSnapshotMasking(splitCensus);
        const splitMask = snapshotTextMasker(splitMasking);
        expect(splitMask('Public page content 12 34')).toBe('Public page content [MASKED]');

        // Soft characters, ZWSP, multiline whitespace, password/OTP, readonly/disabled, contenteditable
        const fixture = createSnapshotMaskingFixture([
            { backendNodeId: 10, type: 'PASSWORD', value: 'pw\u200b\u00ad\n secret' },
            { backendNodeId: 11, autocomplete: 'section-a one-time-code', value: '991122' },
            { backendNodeId: 12, nodeName: 'INPUT', type: 'email', attributes: ['readonly', ''], value: 'ro@example.test' },
            { backendNodeId: 13, nodeName: 'DIV', attributes: ['contenteditable', 'true'], text: true, value: 'editable-div' },
            { backendNodeId: 14, nodeName: 'INPUT', type: 'text', value: 'normal-text' },
        ]);
        const masking = readSnapshotMasking(fixture);
        expect(masking.hasSensitiveFields).toBe(true);
        expect(masking.sensitiveBackendNodeIds.has(10)).toBe(true);
        expect(masking.sensitiveBackendNodeIds.has(11)).toBe(true);
        expect(masking.editableBackendNodeIds.get(12)).toBe(false);
        expect(masking.editableBackendNodeIds.get(13)).toBe(true);
        expect(masking.editableBackendNodeIds.get(14)).toBe(true);

        const mask = snapshotTextMasker(masking);
        expect(mask('a pw\u200b\u00ad\n secret b pw secret c 991122 d')).toBe('a [MASKED] b [MASKED] c [MASKED] d');

        // Overlapping secrets across batches never leak tail characters
        const longOverlap = 'LONG-OVERLAP-PREFIX-bcde';
        const shortOverlap = 'bcde-TAIL';
        const overlapMask = snapshotTextMasker({
            hasSensitiveFields: true,
            hasSensitiveScreenshotContent: true,
            values: [longOverlap, shortOverlap, ...Array.from({ length: 1_500 }, (_, i) => `pad-secret-token-${i}`)],
            sensitiveBackendNodeIds: new Set(),
            editableBackendNodeIds: new Map(),
        });
        const overlapOut = overlapMask('prefix LONG-OVERLAP-PREFIX-bcde-TAIL-end suffix');
        expect(overlapOut).not.toContain(longOverlap);
        expect(overlapOut).not.toContain(shortOverlap);
        expect(overlapOut).toBe('prefix [MASKED]-end suffix');
    });

    it('fails closed on malformed privacy census inputs', () => {
        expect(() => readSnapshotMasking(null)).toThrow();
        expect(() => readSnapshotMasking({ strings: [], documents: [] })).toThrow();
        expect(() => readSnapshotMasking({ strings: [123], documents: [{ nodes: { parentIndex: [], backendNodeId: [], nodeName: [], nodeValue: [], attributes: [] }, layout: { nodeIndex: [], styles: [] } }] })).toThrow();

        const badAttr = createSnapshotMaskingFixture([{ type: 'password', value: 's' }]);
        badAttr.documents[0]!.nodes.attributes[1] = [4];
        expect(() => readSnapshotMasking(badAttr)).toThrow('Incomplete browser privacy census');

        const badParent = createSnapshotMaskingFixture([{ type: 'password', value: 's' }]);
        badParent.documents[0]!.nodes.parentIndex[1] = 1;
        expect(() => readSnapshotMasking(badParent)).toThrow('Incomplete browser privacy census');

        const badFloat = createSnapshotMaskingFixture([{ type: 'password', value: 's' }]);
        badFloat.documents[0]!.nodes.backendNodeId[0] = 1.5;
        expect(() => readSnapshotMasking(badFloat)).toThrow();
    });

    it('processes flat 10,000-node public DOM cleanly', () => {
        const census = buildFlatPublicCensus(10_000);
        const t0 = performance.now();
        const masking = readSnapshotMasking(census);
        const elapsedMs = performance.now() - t0;
        expect(masking.hasSensitiveFields).toBe(false);
        expect(masking.values).toEqual([]);
        expect(masking.editableBackendNodeIds.size).toBe(10_000);
        console.log(`[w39a-metric] snapshotMasking flat N=10000: ${elapsedMs.toFixed(2)}ms`);
    });
});

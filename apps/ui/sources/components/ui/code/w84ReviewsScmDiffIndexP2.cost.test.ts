import { describe, expect, it } from 'vitest';

import { extractUnifiedDiffForSingleFile } from '@/scm/diff/extractUnifiedDiffForSingleFile';
import { buildCodeLinesFromUnifiedDiff } from '@/components/ui/code/model/buildCodeLinesFromUnifiedDiff';
import { buildDiffFileEntries } from '@/components/ui/code/model/diff/diffViewModel';
import { resolveCodeLineAnchor } from '@/components/ui/code/reviewComments/resolveCodeLineAnchor';
import { buildCodeLinesFromFile } from '@/components/ui/code/model/buildCodeLinesFromFile';
import { computeLineContentHash } from '@/utils/text/lineContentHash';
import { createFileViewerFindModel } from '@/components/workspaces/files/details/useFileViewerFind';
import {
    buildChangedOnlyTreeNodes,
    resolveChangedOnlyTreeInitiallyClosedPaths,
} from '@/components/workspaces/files/repositoryTree/buildChangedFilesOutlineTree';

describe('W84-REVIEWS-SCM-DIFF-INDEX-P2 UI diff, review anchor, find & tree cost contracts', () => {
    it('C6 extractUnifiedDiffForSingleFile: slices a 200-file patch without splitting the whole patch into lines', () => {
        const files = Array.from({ length: 200 }, (_, i) => [
            `diff --git a/src/file-${i}.ts b/src/file-${i}.ts`,
            `index 1111111..2222222 100644`,
            `--- a/src/file-${i}.ts`,
            `+++ b/src/file-${i}.ts`,
            `@@ -1,4 +1,4 @@`,
            ` const keep = ${i};`,
            `-const oldVal = ${i};`,
            `+const newVal = ${i};`,
            ` export { keep };`,
        ].join('\n'));
        const patch = `${files.join('\n')}\n`;

        const origSplit = String.prototype.split;
        let fullPatchSplits = 0;
        String.prototype.split = function (this: string, sep: any, limit?: number) {
            if (this.length > 5000 && sep === '\n') fullPatchSplits += 1;
            return origSplit.call(this, sep, limit);
        };
        try {
            const extracted = extractUnifiedDiffForSingleFile({ patch, path: 'src/file-173.ts' });
            expect(extracted).toContain('diff --git a/src/file-173.ts b/src/file-173.ts');
            expect(extracted).toContain('+const newVal = 173;');
            expect(extracted).not.toContain('src/file-174.ts');
            expect(fullPatchSplits).toBe(0);
        } finally {
            String.prototype.split = origSplit;
        }
    });

    it('C7 buildCodeLinesFromUnifiedDiff: avoids O(K^2) Array.prototype.shift on large replaced blocks', () => {
        const k = 400;
        const removed = Array.from({ length: k }, (_, i) => `-const before_${i} = ${i};`);
        const added = Array.from({ length: k }, (_, i) => `+const after_${i} = ${i + 1};`);
        const unifiedDiff = [
            'diff --git a/src/big.ts b/src/big.ts',
            '--- a/src/big.ts',
            '+++ b/src/big.ts',
            `@@ -1,${k} +1,${k} @@`,
            ...removed,
            ...added,
            '',
        ].join('\n');

        const origShift = Array.prototype.shift;
        let shiftCalls = 0;
        Array.prototype.shift = function <T>(this: T[]) {
            shiftCalls += 1;
            return origShift.call(this);
        };
        try {
            const lines = buildCodeLinesFromUnifiedDiff({
                unifiedDiff,
                hideFilePrelude: true,
                intraLineDiff: { enabled: true, maxLines: 5000, maxLineLength: 200, maxPairs: 500 },
            });
            expect(lines.filter((l) => l.kind === 'add')).toHaveLength(k);
            expect(lines.filter((l) => l.kind === 'add' && l.renderIntraLineDiffSegments !== null)).toHaveLength(k);
            expect(shiftCalls).toBe(0);
        } finally {
            Array.prototype.shift = origShift;
        }
    });

    it('C8 diffViewModel: buildDiffFileEntries computes stats, filePath and kind without full-diff split(\n)', () => {
        const bigModified = [
            'diff --git a/src/large.ts b/src/large.ts',
            'index 1111111..2222222 100644',
            '--- a/src/large.ts',
            '+++ b/src/large.ts',
            '@@ -1,500 +1,500 @@',
            ...Array.from({ length: 500 }, (_, i) => `-old line ${i}`),
            ...Array.from({ length: 500 }, (_, i) => `+new line ${i}`),
            '',
        ].join('\n');

        const origSplit = String.prototype.split;
        let largeSplits = 0;
        String.prototype.split = function (this: string, sep: any, limit?: number) {
            if (this.length > 2000 && sep === '\n') largeSplits += 1;
            return origSplit.call(this, sep, limit);
        };
        try {
            const entries = buildDiffFileEntries([{ unifiedDiff: bigModified }]);
            expect(entries).toHaveLength(1);
            expect(entries[0]).toMatchObject({ filePath: 'src/large.ts', added: 500, removed: 500, kind: undefined });
            expect(largeSplits).toBe(0);
        } finally {
            String.prototype.split = origSplit;
        }
    });

    it('C9 resolveCodeLineAnchor: resolves 40 shifted review comments on a 1,000-line file with O(L + C) line text reads instead of O(C * L)', () => {
        const text = Array.from({ length: 1000 }, (_, i) => `export const uniqueLine_${i} = ${i};`).join('\n');
        let textReads = 0;
        const lines = buildCodeLinesFromFile({ text }).map((line) => ({
            ...line,
            get renderCodeText() {
                textReads += 1;
                return line.renderCodeText;
            },
        }));

        for (let c = 0; c < 40; c += 1) {
            const realLine = 100 + c * 15;
            const res = resolveCodeLineAnchor({
                filePath: 'src/big.ts',
                source: 'file',
                lines,
                anchor: {
                    kind: 'line',
                    filePath: 'src/big.ts',
                    line: realLine + 50, // shifted stale coordinate
                    lineHash: computeLineContentHash(`export const uniqueLine_${realLine - 1} = ${realLine - 1};`),
                },
            });
            expect(res.status).toBe('hash');
            expect(res.lines[0]?.newLine).toBe(realLine);
        }
        // Old O(C * L) code read renderCodeText ~40 * 1000 = 40,000+ times; indexed hash lookup reads <= ~1,200 times.
        expect(textReads).toBeLessThan(2000);
    });

    it('C10 createFileViewerFindModel: steps through 1,000 matches in O(1) without rebuilding all 1,000 line entries per step', () => {
        const text = Array.from({ length: 1000 }, (_, i) => `needle ${i}`).join('\n');
        const model = createFileViewerFindModel(() => ({ path: 'big.ts', mode: 'file', text }));
        model.open();
        model.setQuery('needle');

        const origMapSet = Map.prototype.set;
        let mapSetsDuringSteps = 0;
        Map.prototype.set = function (this: Map<unknown, unknown>, k: unknown, v: unknown) {
            mapSetsDuringSteps += 1;
            return origMapSet.call(this, k, v);
        };
        try {
            for (let s = 0; s < 20; s += 1) {
                model.step(1);
            }
        } finally {
            Map.prototype.set = origMapSet;
        }
        expect(model.status).toMatchObject({ current: 21, total: 1000 });
        // Old code called Map.set ~2,000 times per step (40,000 sets for 20 steps); O(1) step touches only 2 keys/step!
        expect(mapSetsDuringSteps).toBeLessThanOrEqual(80);
    });

    it('C11 buildChangedFilesOutlineTree: caches sorted outline tree across folder toggle calls for identical files array', () => {
        let fullPathReads = 0;
        const files = Array.from({ length: 500 }, (_, i) => {
            const path = `pkg-${i % 10}/sub-${Math.floor(i / 50)}/file-${i}.ts`;
            return {
                get fullPath() {
                    fullPathReads += 1;
                    return path;
                },
            };
        });
        const initialClosed = resolveChangedOnlyTreeInitiallyClosedPaths(files, 40);
        expect(fullPathReads).toBe(500);

        fullPathReads = 0;
        const rowsOpen = buildChangedOnlyTreeNodes(files, new Set());
        const rowsClosed = buildChangedOnlyTreeNodes(files, initialClosed);
        expect(rowsOpen.length).toBeGreaterThan(rowsClosed.length);
        // Zero redundant outline tree rebuilds / path scans when toggling closedPaths on the same files array!
        expect(fullPathReads).toBe(0);
    });
});

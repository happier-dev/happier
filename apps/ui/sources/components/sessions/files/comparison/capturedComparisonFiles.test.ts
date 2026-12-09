import { describe, expect, it, vi } from 'vitest';
import * as diffHunks from '@happier-dev/protocol/diff/hunks';
import { ScmComparisonSchema } from '@happier-dev/protocol/scm';
import { buildCapturedComparisonFiles } from './capturedComparisonFiles';

describe('captured Files evidence projection', () => {
    it('counts missing line deltas without allocating parsed hunks and preserves supplied zero counts', () => {
        const comparison = ScmComparisonSchema.parse({ id: 'counts', source: { kind: 'commit', commit: 'oid' },
            repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', reasons: [],
                files: ['known.ts', 'missing.ts'].map(path => ({ path, changeKind: 'modified', binary: false,
                    generated: false, lockfile: false, ...(path === 'known.ts' ? { linesAdded: 0, linesRemoved: 7 } : { linesAdded: 3 }),
                    evidence: { state: 'available', unifiedDiff: '@@ -1 +1 @@\n-old\n+new\n' }, occurrences: [] })) } });
        const parse = vi.spyOn(diffHunks, 'parseUnifiedDiffHunks');
        try {
            const result = buildCapturedComparisonFiles(comparison);
            expect(result.files.map(file => [file.linesAdded, file.linesRemoved])).toEqual([[0, 7], [3, 1]]);
            expect(parse).toHaveBeenCalledTimes(0);
        } finally { parse.mockRestore(); }
    });

    it('keeps renamed paths, every missing file and supplied partial bytes without mutable capabilities', () => {
        const comparison = ScmComparisonSchema.parse({ id: 'captured', source: { kind: 'commit', commit: 'oid' },
            repository: { rootPath: '/repo' }, endpoints: { before: 'before', after: 'after' },
            inventory: { state: 'incomplete', reasons: ['page_failed'], files: [
                { path: 'new.ts', previousPath: 'old.ts', changeKind: 'renamed', binary: false, generated: false, lockfile: false,
                    evidence: { state: 'available', unifiedDiff: 'diff --git a/old.ts b/new.ts\n--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-old\n+new\n' }, occurrences: [] },
                { path: 'partial.ts', changeKind: 'modified', binary: null, generated: false, lockfile: false,
                    evidence: { state: 'unavailable', reason: 'patch_truncated', unifiedDiff: '@@ -1 +1 @@\n-old\n+partial\n' }, occurrences: [] },
                { path: 'missing.png', changeKind: 'added', binary: null, generated: false, lockfile: false,
                    evidence: { state: 'unavailable', reason: 'patch_unavailable' }, occurrences: [] },
            ] } });
        const result = buildCapturedComparisonFiles(comparison);
        expect(result.files.map((file) => file.fullPath)).toEqual(['new.ts', 'partial.ts', 'missing.png']);
        expect(result.files[0]).toMatchObject({ oldPath: 'old.ts', status: 'renamed', linesAdded: 1, linesRemoved: 1 });
        expect(result.files[1]).toMatchObject({ isComplete: false, linesAdded: 1, linesRemoved: 1 });
        expect(result.files[2]?.isBinary).toBeUndefined();
        expect(result.diffByPath.get('partial.ts')).toContain('+partial');
        expect(result.diffByPath.has('missing.png')).toBe(true);
        expect(result.diffByPath.get('missing.png')).toBeNull();
        expect([...result.unavailableByPath]).toEqual([['partial.ts', 'patch_truncated'], ['missing.png', 'patch_unavailable']]);
        expect(result.snapshot.capabilities).toBeUndefined();
        expect(result.snapshot.branch.head).toBeNull();
        expect(result.snapshot.projectKey).toBe(comparison.id);
    });
});

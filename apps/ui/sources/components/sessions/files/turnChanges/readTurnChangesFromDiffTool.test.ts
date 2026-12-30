import { describe, expect, it } from 'vitest';

import { readTurnChangesFromDiffTool } from './readTurnChangesFromDiffTool';
import { summarizeTurnChanges } from './turnChangesCardModel';
import { createTurnDiffToolMetadataFixture } from './turnDiffToolTestFixture';

const TURN_META = createTurnDiffToolMetadataFixture('claude', {
    turnId: 'turn-4',
    sessionId: 'session-1',
    source: 'canonical_diff_tool',
    confidence: 'exact',
    turnStatus: 'completed',
    seqRange: { startSeqInclusive: 10, endSeqInclusive: 20 },
});

describe('readTurnChangesFromDiffTool', () => {
    it('preserves the first hunk target from canonical turn evidence, including removed files', () => {
        const result = readTurnChangesFromDiffTool({ name: 'Diff', input: { _happier: TURN_META, files: [
            { file_path: 'src/a.ts', unified_diff: '@@ -40,2 +40,2 @@\n context\n-old\n+new\n@@ -90 +90 @@\n-next\n+later\n' },
            { file_path: 'src/deleted.ts', change_kind: 'deleted', unified_diff: '@@ -12,2 +0,0 @@\n-old\n-gone\n' },
            { file_path: 'src/no-diff.ts', stats: { addedLines: 3, removedLines: 0 } },
        ] } });
        expect(result).toMatchObject({ firstHunkAnchors: {
            'src/a.ts': { kind: 'diffLine', side: 'after', startLine: 40, newLine: 40, oldLine: null },
            'src/deleted.ts': { kind: 'diffLine', side: 'before', startLine: 12, oldLine: 12, newLine: null },
        } });
        expect(result?.firstHunkAnchors['src/no-diff.ts']).toBeUndefined();
    });

    it('reads the turn-end recap as that turn’s files with their line counts, one row per path', () => {
        const result = readTurnChangesFromDiffTool({
            name: 'Diff',
            input: {
                _happier: TURN_META,
                files: [
                    { file_path: 'src/a.ts', change_kind: 'modified', unified_diff: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,2 @@\n-x\n+y\n+z\n' },
                    { file_path: 'src/new.ts', change_kind: 'added', stats: { addedLines: 21, removedLines: 0 } },
                    { file_path: 'img.png', change_kind: 'modified', binary: true },
                    { file_path: 'src/a.ts', change_kind: 'modified', stats: { addedLines: 4, removedLines: 2 } },
                ],
            },
        });
        expect(result?.turnId).toBe('turn-4');
        expect(result?.files.map((file) => [file.fullPath, file.status, file.linesAdded, file.linesRemoved, file.isComplete])).toEqual([
            ['src/a.ts', 'modified', 4, 2, undefined],
            ['src/new.ts', 'added', 21, 0, undefined],
            // No diff and no statistics: the counts are unknown, not zero.
            ['img.png', 'modified', 0, 0, false],
        ]);
    });

    it.each([
        { stats: undefined, added: 1, removed: 1 },
        { stats: { addedLines: 0 }, added: 0, removed: 1 },
        { stats: { removedLines: 3 }, added: 1, removed: 3 },
    ])('counts header-like hunk lines in the file and recap with stats $stats', ({ stats, added, removed }) => {
        const path = 'src/query.sql';
        const diff = 'diff --git a/src/query.sql b/src/query.sql\n--- a/src/query.sql\n+++ b/src/query.sql\n'
            + '@@ -1 +1 @@\n---old\n+++new\n';
        const result = readTurnChangesFromDiffTool({ name: 'Diff', input: { _happier: TURN_META, files: [
            { file_path: path, unified_diff: diff, stats },
        ] } });

        expect(result?.files).toMatchObject([{ fullPath: path, linesAdded: added, linesRemoved: removed }]);
        expect(summarizeTurnChanges(result!.files)).toMatchObject({ added, removed, linesKnown: true });
    });

    it('puts the Agent’s files first and counts only its lines in a file somebody else also wrote', () => {
        const checkpoint = { source: 'scm_checkpoint', confidence: 'exact' };
        const result = readTurnChangesFromDiffTool({ name: 'Diff', input: { _happier: TURN_META, files: [
            { file_path: 'a-foreign.ts', change_kind: 'added', ...checkpoint, stats: { addedLines: 9, removedLines: 0 } },
            { file_path: 'mixed.ts', change_kind: 'added', ...checkpoint, stats: { addedLines: 5, removedLines: 0 } },
            { file_path: 'mixed.ts', source: 'provider_tool', stats: { addedLines: 2, removedLines: 0 } },
            { file_path: 'uncounted.ts', source: 'provider_tool' },
            { file_path: 'uncounted.ts', ...checkpoint, stats: { addedLines: 4, removedLines: 4 } },
        ] } });
        expect(result?.agentFileCount).toBe(2);
        expect(result?.files.map((file) => [file.fullPath, file.status, file.linesAdded, file.linesRemoved])).toEqual([
            ['mixed.ts', 'added', 2, 0],
            // The Agent reported the edit without its lines: the folder's own count stands.
            ['uncounted.ts', 'modified', 4, 4],
            ['a-foreign.ts', 'added', 9, 0],
        ]);
    });

    it('is not a turn’s changes for an ordinary diff or another tool', () => {
        expect(readTurnChangesFromDiffTool({ name: 'Diff', input: { unified_diff: '--- a\n+++ b\n' } })).toBeNull();
        expect(readTurnChangesFromDiffTool({ name: 'Patch', input: { _happier: TURN_META, files: [] } })).toBeNull();
    });
});

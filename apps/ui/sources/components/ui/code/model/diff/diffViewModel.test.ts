import { describe, expect, it } from 'vitest';

import { buildCommitDiffFileEntries, buildDiffFileEntries, normalizeDiffFileInputs } from './diffViewModel';

describe('diffViewModel', () => {
    it('preserves raw commit diff text and Git combined patches without file headers', () => {
        const raw = 'commit abcdef\nhost-specific text preview\n';
        const combined = 'commit abcdef\nCommitDate: Tue Dec 29 00:00:00 2026 +0000\n\ndiff --cc logo.png\n';
        for (const unifiedDiff of [raw, combined]) {
            expect(buildCommitDiffFileEntries(unifiedDiff)).toEqual([expect.objectContaining({ unifiedDiff })]);
        }
    });

    it('normalizes mixed input shapes into canonical diff inputs', () => {
        const normalized = normalizeDiffFileInputs({
            files: [
                { file_path: 'a.txt', unified_diff: '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n' },
                { filePath: 'b.txt', oldText: 'old', newText: 'new' },
            ],
        });

        expect(normalized).toEqual([
            { filePath: 'a.txt', unifiedDiff: '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new\n' },
            { filePath: 'b.txt', oldText: 'old', newText: 'new' },
        ]);
    });

    it('derives kind and stats from unified diff blocks', () => {
        const entries = buildDiffFileEntries([
            {
                unifiedDiff: [
                    'diff --git a/new.txt b/new.txt',
                    'new file mode 100644',
                    '--- /dev/null',
                    '+++ b/new.txt',
                    '@@ -0,0 +1 @@',
                    '+hello',
                ].join('\n'),
            },
        ]);

        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({
            filePath: 'new.txt',
            kind: 'new',
            added: 1,
            removed: 0,
        });
    });

    it.each([
        { unifiedDiff: 'diff --git a/docs/release notes.md b/docs/release notes.md\n--- a/docs/release notes.md\n+++ b/docs/release notes.md\t\n@@ -1 +1 @@\n-old\n+new\n',
            filePath: 'docs/release notes.md', kind: undefined, added: 1, removed: 1 },
        { unifiedDiff: 'diff --git a/docs/old notes.md b/docs/new notes.md\nsimilarity index 100%\nrename from docs/old notes.md\nrename to docs/new notes.md\n',
            filePath: 'docs/new notes.md', kind: 'renamed', added: 0, removed: 0 },
        { unifiedDiff: '--- a/docs/removed notes.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n',
            filePath: 'docs/removed notes.md', kind: 'deleted', added: 0, removed: 1 },
        { unifiedDiff: 'diff --git "a/docs/notes\\told.md" "b/docs/notes\\told.md"\nold mode 100644\nnew mode 100755\n',
            filePath: 'docs/notes\told.md', kind: undefined, added: 0, removed: 0 },
    ])('uses the complete path $filePath', ({ unifiedDiff, ...entry }) => {
        expect(buildDiffFileEntries([{ unifiedDiff }])[0]).toMatchObject(entry);
    });

    it('approximates net line growth and shrinkage for large text pairs', () => {
        const oldText = Array.from({ length: 15_000 }, (_, index) => `old-${index}`).join('\n');
        const newText = Array.from({ length: 16_000 }, (_, index) => `new-${index}`).join('\n');

        const entries = buildDiffFileEntries([
            {
                filePath: 'large.txt',
                oldText,
                newText,
            },
            {
                filePath: 'shrinking.txt',
                oldText: newText,
                newText: oldText,
            },
        ]);

        expect(entries.map(({ added, removed }) => ({ added, removed }))).toEqual([
            { added: 1_000, removed: 0 },
            { added: 0, removed: 1_000 },
        ]);
    });
});

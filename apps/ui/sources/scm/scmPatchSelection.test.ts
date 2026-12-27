import { describe, expect, it } from 'vitest';
import { isScmPatchBoundToPath } from '@happier-dev/protocol/scm';

import { buildPatchFromSelectedDiffLines, extractSelectedDiffLineKeysFromPatch } from './scmPatchSelection';

const sampleDiff = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1111111..2222222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,4 +1,4 @@',
    ' keep-1',
    '-old-line',
    '+new-line',
    ' keep-2',
].join('\n');

describe('buildPatchFromSelectedDiffLines', () => {
    it('returns null when no selected diff lines are provided', () => {
        const patch = buildPatchFromSelectedDiffLines(sampleDiff, new Set<string>());
        expect(patch).toBeNull();
    });

    it('builds a valid add-only patch hunk for selected + lines', () => {
        const patch = buildPatchFromSelectedDiffLines(sampleDiff, new Set(['additions:2']));
        expect(patch).toContain('diff --git a/src/a.ts b/src/a.ts');
        expect(patch).toContain('@@ -1,3 +1,4 @@');
        expect(patch).toContain(' old-line');
        expect(patch).toContain('+new-line');
        expect(patch).not.toContain('\n-old-line\n');
    });

    it('builds a valid remove-only patch hunk for selected - lines', () => {
        const patch = buildPatchFromSelectedDiffLines(sampleDiff, new Set(['deletions:2']));
        expect(patch).toContain('diff --git a/src/a.ts b/src/a.ts');
        expect(patch).toContain('@@ -1,3 +1,2 @@');
        expect(patch).toContain('-old-line');
    });

    it('keeps paired delete/add selection in a single coherent hunk', () => {
        const patch = buildPatchFromSelectedDiffLines(sampleDiff, new Set(['deletions:2', 'additions:2']));
        expect(patch).toBeTruthy();
        expect(patch).toContain(' keep-1');
        expect(patch).toContain('-old-line');
        expect(patch).toContain('+new-line');
        expect(patch).toContain(' keep-2');

        const hunkCount = (patch?.match(/^@@/gm) ?? []).length;
        expect(hunkCount).toBe(1);
    });

    it('drops unselected deletions for unstage mode when only additions are selected', () => {
        const patch = buildPatchFromSelectedDiffLines(sampleDiff, new Set(['additions:2']), {
            mode: 'unstage',
        });
        expect(patch).toContain('+new-line');
        expect(patch).not.toContain(' old-line');
        expect(patch).not.toContain('\n-old-line\n');
    });

    it('preserves no-newline markers for selected changes', () => {
        const noNewlineDiff = [
            'diff --git a/src/no-newline.txt b/src/no-newline.txt',
            '--- a/src/no-newline.txt',
            '+++ b/src/no-newline.txt',
            '@@ -1 +1 @@',
            '-old',
            '+new',
            '\\ No newline at end of file',
        ].join('\n');

        const patch = buildPatchFromSelectedDiffLines(noNewlineDiff, new Set(['additions:1']));
        expect(patch).toContain('+new');
        expect(patch).toContain('\\ No newline at end of file');
    });

    it('emits distinct hunks when selecting changes from separate hunks', () => {
        const multiHunkDiff = [
            'diff --git a/src/multi.ts b/src/multi.ts',
            'index 1111111..2222222 100644',
            '--- a/src/multi.ts',
            '+++ b/src/multi.ts',
            '@@ -1,3 +1,3 @@',
            ' keep-a',
            '-old-a',
            '+new-a',
            ' keep-b',
            '@@ -10,3 +10,3 @@',
            ' keep-c',
            '-old-c',
            '+new-c',
            ' keep-d',
        ].join('\n');

        const patch = buildPatchFromSelectedDiffLines(multiHunkDiff, new Set(['additions:2', 'additions:11']));
        expect(patch).toContain('+new-a');
        expect(patch).toContain('+new-c');
        const hunkCount = (patch?.match(/^@@/gm) ?? []).length;
        expect(hunkCount).toBe(2);
    });
});

describe('extractSelectedDiffLineKeysFromPatch', () => {
    it('treats content starting with file-header markers as changed lines inside a hunk', () => {
        const diff = '--- a/a\n+++ b/a\n@@ -1 +1 @@\n---old\n+++new\n';
        expect(extractSelectedDiffLineKeysFromPatch(diff)).toEqual(new Set(['deletions:1', 'additions:1']));
        const patch = buildPatchFromSelectedDiffLines(diff, new Set(['deletions:1', 'additions:1']));
        expect(patch).toContain('\n---old\n+++new\n');
    });
    it.each([['removed', ['deletions:1']], ['added', ['additions:1']], ['replaced', ['deletions:1', 'additions:1']]])(
        'keeps the patch of a %s SQL comment bound to its one file', (_change, keys) => {
            const diff = 'diff --git a/query.sql b/query.sql\n--- a/query.sql\n+++ b/query.sql\n@@ -1,2 +1,2 @@\n--- old comment\n+++ note\n select 1;\n';
            const patch = buildPatchFromSelectedDiffLines(diff, new Set(keys));
            expect(isScmPatchBoundToPath('query.sql', patch ?? '')).toBe(true);
            expect(isScmPatchBoundToPath('query.sql', `${patch}${diff.replaceAll('query.sql', 'other.sql')}`)).toBe(false);
        });
    it('recovers selected addition and deletion keys from a generated patch', () => {
        const patch = buildPatchFromSelectedDiffLines(sampleDiff, new Set(['deletions:2', 'additions:2']));
        expect(patch).toBeTruthy();

        const keys = extractSelectedDiffLineKeysFromPatch(patch ?? '');

        expect(keys).toEqual(new Set(['deletions:2', 'additions:2']));
    });
});

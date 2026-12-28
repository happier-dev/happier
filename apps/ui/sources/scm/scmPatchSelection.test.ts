import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { assert, describe, expect, it } from 'vitest';
import { isScmPatchBoundToPath } from '@happier-dev/protocol/scm';

import { gitChangeExclude, gitChangeInclude } from '../../../../packages/plugins/scm-git/src/operations/changeApply';
import { gitCommitCreate } from '../../../../packages/plugins/scm-git/src/operations/commitOperations';
import { gitDiffFile } from '../../../../packages/plugins/scm-git/src/operations/readOperations';
import { runWithRealGitScmRuntime } from '../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import type { ScmBackendContext } from '../../../../packages/plugins/scm-git/src/types';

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

function createSelectionRepository(before: string | null) {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'scm-line-selection-')));
    const path = 'selected file.txt';
    const file = join(cwd, path);
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Happier Test');
    git('config', 'core.autocrlf', 'false');
    git('config', 'core.filemode', 'true');
    git('config', 'commit.gpgsign', 'false');
    if (before !== null) {
        writeFileSync(file, before);
        git('add', '--', path);
    }
    git('commit', '-qm', 'base', '--allow-empty');
    const context: ScmBackendContext = { cwd, projectKey: 'test', detection: { isRepo: true, rootPath: cwd, mode: '.git' } };
    return { cwd, path, file, git, context };
}

describe.each(['index', 'atomic commit'] as const)('selected Git lines through %s', (strategy) => {
    const cases = [
        { name: 'unterminated context', before: 'old\ntail', after: 'new\ntail',
            keys: ['deletions:1', 'additions:1'], expected: 'new\ntail' },
        { name: 'omitted unterminated addition', before: 'head\nold\n', after: 'head\nnew',
            keys: ['deletions:2'], expected: 'head\n' },
        { name: 'executable bit change', before: 'old\nkeep\n', after: 'new\nkeep\n',
            keys: ['deletions:1', 'additions:1'], expected: 'new\nkeep\n', executable: true },
        { name: 'partial file deletion', before: 'drop\nkeep\n', after: null,
            keys: ['deletions:1'], expected: 'keep\n' },
        { name: 'partial file creation', before: null, after: 'skip\nkeep\n',
            keys: ['additions:2'], expected: 'keep\n' },
        { name: 'full file deletion', before: 'drop\n', after: null,
            keys: ['deletions:1'], expected: null },
    ];
    const supportedCases = cases.filter(({ executable }) => !executable || process.platform !== 'win32');
    it.each(supportedCases)('applies only the selected lines with $name', async ({ before, after, keys, expected, executable }) => {
        const { cwd, path, file, git, context } = createSelectionRepository(before);
        try {
            if (after === null) {
                rmSync(file);
            } else {
                writeFileSync(file, after);
                if (executable) chmodSync(file, 0o755);
            }

            const diff = await runWithRealGitScmRuntime(() => gitDiffFile({ context, request: { path } }));
            expect(diff.success, diff.error).toBe(true);
            const patch = buildPatchFromSelectedDiffLines(diff.diff ?? '', new Set(keys));
            assert(patch);
            const result = await runWithRealGitScmRuntime(() => strategy === 'index'
                ? gitChangeInclude({ context, request: { patch } })
                : gitCommitCreate({ context, request: { message: 'selected', patches: [{ path, patch }] } }));
            expect(result.success, JSON.stringify(result)).toBe(true);
            const entry = strategy === 'index' ? git('ls-files', '--stage', '--', path) : git('ls-tree', 'HEAD', '--', path);
            if (expected === null) {
                expect(entry).toBe('');
            } else {
                expect(git('show', strategy === 'index' ? `:${path}` : `HEAD:${path}`)).toBe(expected);
                expect(entry.split(' ')[0]).toBe('100644');
            }
            if (executable) expect(git('diff', '--summary', '--', path)).toContain('100644 => 100755');
        } finally {
            rmSync(cwd, { recursive: true, force: true });
        }
    });
});

describe('reverse selected Git lines', () => {
    it.each([
        { name: 'unterminated context', before: 'old\ntail', staged: 'new\ntail',
            keys: ['deletions:1', 'additions:1'], expected: 'old\ntail' },
        { name: 'a staged new file', before: null, staged: 'keep\ndrop\n',
            keys: ['additions:2'], expected: 'keep\n' },
    ])('unstages selected lines with $name', async ({ before, staged, keys, expected }) => {
        const { cwd, path, file, git, context } = createSelectionRepository(before);
        try {
            writeFileSync(file, staged);
            git('add', '--', path);
            const diff = await runWithRealGitScmRuntime(() => gitDiffFile({ context, request: { path, area: 'included' } }));
            expect(diff.success, diff.error).toBe(true);
            const patch = buildPatchFromSelectedDiffLines(diff.diff ?? '', new Set(keys), { mode: 'unstage' });
            assert(patch);
            const result = await runWithRealGitScmRuntime(() => gitChangeExclude({ context, request: { patch } }));
            expect(result.success, result.error).toBe(true);
            expect(git('show', `:${path}`)).toBe(expected);
        } finally {
            rmSync(cwd, { recursive: true, force: true });
        }
    });
});

import { describe, expect, it } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SCM_OPERATION_ERROR_CODES, isScmPatchBoundToPath, parseScmPatchPaths, splitUnifiedDiffByFile } from '@happier-dev/protocol';
import { createGitWorkspace, createTestRpcManager, runGit as git, createTestGitScmBackendRegistry } from './testRpcHarness';

describe('git RPC handlers', () => {
    it.each([
        { from: 'a/old name.txt', to: 'b/new name.txt' },
        { from: 'a/old café.txt', to: 'b/new café.txt' },
    ])('indexes both names of a Git rename from $from to $to', ({ from, to }) => {
        const rootPath = createGitWorkspace('scm-patch-paths-');
        const runGit = (...args: string[]) => git(rootPath, args);
        const editedPath = 'same file.txt';
        try {
            mkdirSync(join(rootPath, 'a'));
            mkdirSync(join(rootPath, 'b'));
            writeFileSync(join(rootPath, from), 'renamed content\n');
            writeFileSync(join(rootPath, editedPath), 'original content\n');
            runGit('add', '--', from, editedPath);
            runGit('commit', '-m', 'Add files');
            runGit('mv', '--', from, to);
            writeFileSync(join(rootPath, editedPath), 'edited content\n');
            runGit('add', '--', editedPath);

            const patch = runGit('-c', 'core.quotePath=true', 'diff', '--cached', '--find-renames');
            const byPath = new Map(splitUnifiedDiffByFile(patch).flatMap(block => parseScmPatchPaths(block).map(path => [path, block] as const)));
            const rename = byPath.get(from);
            expect.soft(byPath.get(editedPath)).toBeDefined();
            expect.soft(isScmPatchBoundToPath(editedPath, byPath.get(editedPath) ?? '')).toBe(true);
            expect(rename).toBeDefined();
            expect(byPath.get(to)).toBe(rename);
            expect(parseScmPatchPaths(rename ?? '')).toEqual([from, to]);
            expect(isScmPatchBoundToPath(from, rename ?? '')).toBe(false);
            expect(isScmPatchBoundToPath(to, rename ?? '')).toBe(false);
        } finally {
            rmSync(rootPath, { recursive: true, force: true });
        }
    });

    it('stages file-level changes and reports them in snapshot totals', async () => {
        const workspace = createGitWorkspace();
        writeFileSync(join(workspace, 'a.txt'), 'hello\n');
        git(workspace, ['add', 'a.txt']);
        git(workspace, ['commit', '-m', 'init']);
        writeFileSync(join(workspace, 'a.txt'), 'hello world\n');

        const { call } = createTestRpcManager({ registry: createTestGitScmBackendRegistry(), workingDirectory: workspace });

        const stage = await call<any, { cwd?: string; paths: string[] }>(RPC_METHODS.SCM_CHANGE_INCLUDE, {
            cwd: '.',
            paths: ['a.txt'],
        });
        expect(stage.success).toBe(true);

        const status = await call<any, { cwd?: string }>(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: '.' });
        expect(status.success).toBe(true);
        expect(status.snapshot.totals).toMatchObject({ includedFiles: 1, pendingFiles: 0 });
    }, 20_000);

    it('stages a selected hunk patch and leaves remaining lines unstaged', async () => {
        const workspace = createGitWorkspace();
        writeFileSync(join(workspace, 'a.txt'), 'a\nb\n');
        git(workspace, ['add', 'a.txt']);
        git(workspace, ['commit', '-m', 'init']);
        writeFileSync(join(workspace, 'a.txt'), 'A\nB\n');

        const { call } = createTestRpcManager({ registry: createTestGitScmBackendRegistry(), workingDirectory: workspace });
        const patch = [
            'diff --git a/a.txt b/a.txt',
            '--- a/a.txt',
            '+++ b/a.txt',
            '@@ -1 +1 @@',
            '-a',
            '+A',
            '',
        ].join('\n');

        const stage = await call<any, { cwd?: string; patch?: string }>(RPC_METHODS.SCM_CHANGE_INCLUDE, {
            cwd: '.',
            patch,
        });
        expect(stage.success).toBe(true);

        const status = await call<any, { cwd?: string }>(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: '.' });
        expect(status.success).toBe(true);
        expect(status.snapshot.totals.includedFiles).toBe(1);
        expect(status.snapshot.totals.pendingFiles).toBe(1);
        const entry = status.snapshot.entries.find((value: any) => value.path === 'a.txt');
        expect(entry).toBeDefined();
        expect(entry.hasIncludedDelta).toBe(true);
        expect(entry.hasPendingDelta).toBe(true);
    });

    it('returns CHANGE_APPLY_FAILED when selected hunk patch no longer matches worktree', async () => {
        const workspace = createGitWorkspace();
        writeFileSync(join(workspace, 'a.txt'), 'a\nb\n');
        git(workspace, ['add', 'a.txt']);
        git(workspace, ['commit', '-m', 'init']);
        writeFileSync(join(workspace, 'a.txt'), 'X\nB\n');
        git(workspace, ['add', 'a.txt']);

        const { call } = createTestRpcManager({ registry: createTestGitScmBackendRegistry(), workingDirectory: workspace });
        const patch = [
            'diff --git a/a.txt b/a.txt',
            '--- a/a.txt',
            '+++ b/a.txt',
            '@@ -1 +1 @@',
            '-a',
            '+A',
            '',
        ].join('\n');

        const stage = await call<any, { cwd?: string; patch?: string }>(RPC_METHODS.SCM_CHANGE_INCLUDE, {
            cwd: '.',
            patch,
        });
        expect(stage.success).toBe(false);
        expect(stage.errorCode).toBe(SCM_OPERATION_ERROR_CODES.CHANGE_APPLY_FAILED);
    });

    it('stages selected patch lines with no-newline markers', async () => {
        const workspace = createGitWorkspace();
        writeFileSync(join(workspace, 'a.txt'), 'a');
        git(workspace, ['add', 'a.txt']);
        git(workspace, ['commit', '-m', 'init']);
        writeFileSync(join(workspace, 'a.txt'), 'A');

        const { call } = createTestRpcManager({ registry: createTestGitScmBackendRegistry(), workingDirectory: workspace });
        const patch = [
            'diff --git a/a.txt b/a.txt',
            '--- a/a.txt',
            '+++ b/a.txt',
            '@@ -1 +1 @@',
            '-a',
            '\\ No newline at end of file',
            '+A',
            '\\ No newline at end of file',
            '',
        ].join('\n');

        const stage = await call<any, { cwd?: string; patch?: string }>(RPC_METHODS.SCM_CHANGE_INCLUDE, {
            cwd: '.',
            patch,
        });
        expect(stage.success).toBe(true);

        const stagedDiff = git(workspace, ['diff', '--cached', '--', 'a.txt']);
        expect(stagedDiff).toContain('+A');
        expect(stagedDiff).toContain('\\ No newline at end of file');
    });

    it('unstages selected patch lines with no-newline markers', async () => {
        const workspace = createGitWorkspace();
        writeFileSync(join(workspace, 'a.txt'), 'a');
        git(workspace, ['add', 'a.txt']);
        git(workspace, ['commit', '-m', 'init']);
        writeFileSync(join(workspace, 'a.txt'), 'A');
        git(workspace, ['add', 'a.txt']);

        const { call } = createTestRpcManager({ registry: createTestGitScmBackendRegistry(), workingDirectory: workspace });
        const patch = [
            'diff --git a/a.txt b/a.txt',
            '--- a/a.txt',
            '+++ b/a.txt',
            '@@ -1 +1 @@',
            '-a',
            '\\ No newline at end of file',
            '+A',
            '\\ No newline at end of file',
            '',
        ].join('\n');

        const unstage = await call<any, { cwd?: string; patch?: string }>(RPC_METHODS.SCM_CHANGE_EXCLUDE, {
            cwd: '.',
            patch,
        });
        expect(unstage.success).toBe(true);

        const stagedDiff = git(workspace, ['diff', '--cached', '--', 'a.txt']);
        expect(stagedDiff).toBe('');
        const unstagedDiff = git(workspace, ['diff', '--', 'a.txt']);
        expect(unstagedDiff).toContain('+A');
    });

    it('stages selected hunk patches regardless of apply.whitespace repo config', async () => {
        const workspace = createGitWorkspace();
        git(workspace, ['config', 'apply.whitespace', 'error']);
        writeFileSync(join(workspace, 'a.txt'), 'a\n');
        git(workspace, ['add', 'a.txt']);
        git(workspace, ['commit', '-m', 'init']);
        writeFileSync(join(workspace, 'a.txt'), 'A  \n');

        const { call } = createTestRpcManager({ registry: createTestGitScmBackendRegistry(), workingDirectory: workspace });
        const patch = [
            'diff --git a/a.txt b/a.txt',
            '--- a/a.txt',
            '+++ b/a.txt',
            '@@ -1 +1 @@',
            '-a',
            '+A  ',
            '',
        ].join('\n');

        const stage = await call<any, { cwd?: string; patch?: string }>(RPC_METHODS.SCM_CHANGE_INCLUDE, {
            cwd: '.',
            patch,
        });

        expect(stage.success).toBe(true);
        const stagedNames = git(workspace, ['diff', '--cached', '--name-only']);
        expect(stagedNames).toContain('a.txt');
    });

    it('rejects unsafe commit refs for diff-commit requests', async () => {
        const workspace = createGitWorkspace();
        writeFileSync(join(workspace, 'a.txt'), 'hello\n');
        git(workspace, ['add', 'a.txt']);
        git(workspace, ['commit', '-m', 'init']);

        const { call } = createTestRpcManager({ registry: createTestGitScmBackendRegistry(), workingDirectory: workspace });
        const response = await call<any, { cwd?: string; commit: string }>(RPC_METHODS.SCM_DIFF_COMMIT, {
            cwd: '.',
            commit: '--name-only',
        });

        expect(response.success).toBe(false);
        expect(response.errorCode).toBe(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST);
    });

    it('rejects unsafe commit refs for commit-revert requests', async () => {
        const workspace = createGitWorkspace();
        writeFileSync(join(workspace, 'a.txt'), 'hello\n');
        git(workspace, ['add', 'a.txt']);
        git(workspace, ['commit', '-m', 'init']);

        const { call } = createTestRpcManager({ registry: createTestGitScmBackendRegistry(), workingDirectory: workspace });
        const response = await call<any, { cwd?: string; commit: string }>(RPC_METHODS.SCM_COMMIT_BACKOUT, {
            cwd: '.',
            commit: '--abort',
        });

        expect(response.success).toBe(false);
        expect(response.errorCode).toBe(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST);
    }, 20_000);
});

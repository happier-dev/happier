import { describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gitCheckpointAdapter, resolveGitCheckpointBackendContext } from './gitCheckpointAdapter';
import { buildRepositoryCheckpointRefs } from './refs';

// Observe the OS process boundary without replacing Git or the real SCM runtime.
vi.mock('child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('child_process')>();
    return { ...actual, spawn: vi.fn(actual.spawn) };
});

function git(cwd: string, args: readonly string[]): string {
    return execFileSync('git', [...args], {
        cwd,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
    }).trim();
}

function countGitSpawns(): number {
    return vi.mocked(spawn).mock.calls.filter(([cmd]) => String(cmd).endsWith('git')).length;
}

describe('Pass 3 git checkpoint lifecycle spawn cost and parity contract', () => {
    it('resolves non-git directories and standard local git repos (root & subdir) in 0 git spawns while failing closed for worktrees and explicit scmCommandRunner', async () => {
        const nonGitDir = mkdtempSync(join(tmpdir(), 'happier-p3-nogit-'));
        const repoRoot = mkdtempSync(join(tmpdir(), 'happier-p3-repo-'));
        const wtRoot = mkdtempSync(join(tmpdir(), 'happier-p3-wt-'));
        rmSync(wtRoot, { recursive: true, force: true });
        try {
            // 1. Non-git directory -> null with 0 git spawns
            vi.mocked(spawn).mockClear();
            const nonGitCtx = await resolveGitCheckpointBackendContext({ cwd: nonGitDir, workingDirectory: nonGitDir });
            expect(nonGitCtx).toBeNull();
            expect(countGitSpawns()).toBe(0);

            // 2. Standard local git repo (root + nested subdir) -> exact paths with 0 git spawns
            git(repoRoot, ['init', '-q']);
            git(repoRoot, ['config', 'user.name', 'Test']);
            git(repoRoot, ['config', 'user.email', 'test@example.test']);
            const nestedDir = join(repoRoot, 'packages', 'app', 'src');
            mkdirSync(nestedDir, { recursive: true });
            writeFileSync(join(nestedDir, 'index.ts'), 'export const x = 1;\n');
            git(repoRoot, ['add', '-A']);
            git(repoRoot, ['commit', '-qm', 'initial']);

            const canonicalRoot = realpathSync(repoRoot);
            vi.mocked(spawn).mockClear();
            const rootCtx = await resolveGitCheckpointBackendContext({ cwd: repoRoot, workingDirectory: repoRoot });
            expect(countGitSpawns()).toBe(0);
            expect(rootCtx?.detection).toEqual({ isRepo: true, rootPath: canonicalRoot, mode: '.git' });
            expect(rootCtx?.checkpointGitPaths).toEqual({
                index: join(canonicalRoot, '.git', 'index'),
                checkpointEvidence: join(canonicalRoot, '.git', 'happier', 'checkpoint-evidence'),
            });

            vi.mocked(spawn).mockClear();
            const nestedCtx = await resolveGitCheckpointBackendContext({ cwd: nestedDir, workingDirectory: repoRoot });
            expect(countGitSpawns()).toBe(0);
            expect(nestedCtx?.detection).toEqual({ isRepo: true, rootPath: canonicalRoot, mode: '.git' });
            expect(nestedCtx?.checkpointGitPaths).toEqual({
                index: join(canonicalRoot, '.git', 'index'),
                checkpointEvidence: join(canonicalRoot, '.git', 'happier', 'checkpoint-evidence'),
            });

            // 3. Linked git worktree (.git file) -> fails closed to git rev-parse and resolves worktree index
            git(repoRoot, ['worktree', 'add', '-q', wtRoot, '-b', 'wt-p3']);
            vi.mocked(spawn).mockClear();
            const wtCtx = await resolveGitCheckpointBackendContext({ cwd: wtRoot, workingDirectory: wtRoot });
            expect(countGitSpawns()).toBe(1);
            expect(wtCtx?.detection.rootPath).toBe(realpathSync(wtRoot));
            expect(wtCtx?.checkpointGitPaths?.index).toContain('worktrees');

            // 4. Explicit scmCommandRunner -> ALWAYS delegates (never bypasses caller-bound runner/isolation)
            const runnerSpy = vi.fn(async () => ({
                success: false,
                stdout: '',
                stderr: 'scm_exec_unavailable',
                exitCode: -1,
            }));
            await expect(
                resolveGitCheckpointBackendContext({ cwd: repoRoot, workingDirectory: repoRoot, scmCommandRunner: runnerSpy }),
            ).rejects.toThrow();
            expect(runnerSpy).toHaveBeenCalledTimes(1);
        } finally {
            try { git(repoRoot, ['worktree', 'remove', '--force', wtRoot]); } catch {}
            rmSync(nonGitDir, { recursive: true, force: true });
            rmSync(repoRoot, { recursive: true, force: true });
            rmSync(wtRoot, { recursive: true, force: true });
        }
    });

    it('aliases turn-start checkpoints in 0 git spawns (seeded & unseeded, including worktrees) while respecting explicit scmCommandRunner and failing closed on missing source', async () => {
        const repoRoot = mkdtempSync(join(tmpdir(), 'happier-p3-alias-'));
        const wtRoot = mkdtempSync(join(tmpdir(), 'happier-p3-alias-wt-'));
        rmSync(wtRoot, { recursive: true, force: true });
        try {
            git(repoRoot, ['init', '-q']);
            git(repoRoot, ['config', 'user.name', 'Test']);
            git(repoRoot, ['config', 'user.email', 'test@example.test']);
            writeFileSync(join(repoRoot, 'a.txt'), 'v1\n');
            git(repoRoot, ['add', '-A']);
            git(repoRoot, ['commit', '-qm', 'initial']);

            const context = await resolveGitCheckpointBackendContext({ cwd: repoRoot, workingDirectory: repoRoot });
            if (!context) throw new Error('expected git context');
            const refs = buildRepositoryCheckpointRefs({ scopeId: `p3-alias:${repoRoot}`, messageId: 'm1', turnId: 't1' });
            const cap = await gitCheckpointAdapter.capture({ context, checkpointRef: refs.messageStart! });
            expect(cap.success).toBe(true);
            if (!cap.success) throw new Error(cap.error);

            // Seeded alias -> 0 git spawns
            vi.mocked(spawn).mockClear();
            const aliasedSeeded = await gitCheckpointAdapter.alias({
                context,
                sourceRef: refs.messageStart!,
                targetRef: refs.turnStart!,
                sourceCommitSha: cap.commitSha,
            });
            expect(aliasedSeeded.success).toBe(true);
            expect(countGitSpawns()).toBe(0);
            expect(git(repoRoot, ['rev-parse', '--verify', `${refs.turnStart!.ref}^{commit}`])).toBe(cap.commitSha);

            // Unseeded alias -> 0 git spawns (reads loose source ref + writes loose target ref)
            const refs2 = buildRepositoryCheckpointRefs({ scopeId: `p3-alias:${repoRoot}`, messageId: 'm1', turnId: 't2' });
            vi.mocked(spawn).mockClear();
            const aliasedUnseeded = await gitCheckpointAdapter.alias({
                context,
                sourceRef: refs.messageStart!,
                targetRef: refs2.turnStart!,
            });
            expect(aliasedUnseeded.success).toBe(true);
            expect(countGitSpawns()).toBe(0);
            expect(git(repoRoot, ['rev-parse', '--verify', `${refs2.turnStart!.ref}^{commit}`])).toBe(cap.commitSha);

            // Worktree alias -> writes into commonGitDir refs and passes git rev-parse with 0 git spawns
            git(repoRoot, ['worktree', 'add', '-q', wtRoot, '-b', 'wt-alias']);
            const wtCtx = await resolveGitCheckpointBackendContext({ cwd: wtRoot, workingDirectory: wtRoot });
            if (!wtCtx) throw new Error('expected worktree context');
            const wtRefs = buildRepositoryCheckpointRefs({ scopeId: `p3-alias-wt:${wtRoot}`, messageId: 'm1', turnId: 't1' });
            const wtCap = await gitCheckpointAdapter.capture({ context: wtCtx, checkpointRef: wtRefs.messageStart! });
            expect(wtCap.success).toBe(true);
            if (!wtCap.success) throw new Error(wtCap.error);
            vi.mocked(spawn).mockClear();
            const wtAliased = await gitCheckpointAdapter.alias({
                context: wtCtx,
                sourceRef: wtRefs.messageStart!,
                targetRef: wtRefs.turnStart!,
                sourceCommitSha: wtCap.commitSha,
            });
            expect(wtAliased.success).toBe(true);
            expect(countGitSpawns()).toBe(0);
            expect(git(wtRoot, ['rev-parse', '--verify', `${wtRefs.turnStart!.ref}^{commit}`])).toBe(wtCap.commitSha);

            // Missing source ref -> fails closed with missing_source
            const missingRefs = buildRepositoryCheckpointRefs({ scopeId: `p3-alias:${repoRoot}`, messageId: 'missing', turnId: 't3' });
            const missingResult = await gitCheckpointAdapter.alias({
                context,
                sourceRef: missingRefs.messageStart!,
                targetRef: missingRefs.turnStart!,
            });
            expect(missingResult).toMatchObject({ success: false, reason: 'missing_source' });

            // Explicit scmCommandRunner -> MUST NOT bypass runner
            const runnerSpy = vi.fn(async () => ({
                success: false,
                stdout: '',
                stderr: 'scm_exec_unavailable',
                exitCode: -1,
            }));
            const isolatedResult = await gitCheckpointAdapter.alias({
                context: { ...context, scmCommandRunner: runnerSpy },
                sourceRef: refs.messageStart!,
                targetRef: refs.turnStart!,
                sourceCommitSha: cap.commitSha,
            });
            expect(isolatedResult.success).toBe(false);
            expect(runnerSpy).toHaveBeenCalledTimes(1);

            // Repo stays 100% git-fsck clean
            expect(() => git(repoRoot, ['fsck', '--full', '--strict'])).not.toThrow();
        } finally {
            try { git(repoRoot, ['worktree', 'remove', '--force', wtRoot]); } catch {}
            rmSync(repoRoot, { recursive: true, force: true });
            rmSync(wtRoot, { recursive: true, force: true });
        }
    });

    it('short-circuits unchanged-tree checkpoint diffs in 0 git spawns (even across distinct commit SHAs) while still diffing real edits', async () => {
        const repoRoot = mkdtempSync(join(tmpdir(), 'happier-p3-diff-'));
        try {
            git(repoRoot, ['init', '-q']);
            git(repoRoot, ['config', 'user.name', 'Test']);
            git(repoRoot, ['config', 'user.email', 'test@example.test']);
            writeFileSync(join(repoRoot, 'a.txt'), 'hello\n');
            git(repoRoot, ['add', '-A']);
            git(repoRoot, ['commit', '-qm', 'initial']);

            const context = await resolveGitCheckpointBackendContext({ cwd: repoRoot, workingDirectory: repoRoot });
            if (!context) throw new Error('expected git context');
            const refs = buildRepositoryCheckpointRefs({ scopeId: `p3-diff:${repoRoot}`, messageId: 'm1', turnId: 't1' });
            const startCap = await gitCheckpointAdapter.capture({ context, checkpointRef: refs.messageStart! });
            expect(startCap.success).toBe(true);
            if (!startCap.success) throw new Error(startCap.error);

            // Second capture with NO file changes (distinct commit message/SHA, identical treeSha)
            const finalCap = await gitCheckpointAdapter.capture({ context, checkpointRef: refs.turnFinal! });
            expect(finalCap.success).toBe(true);
            if (!finalCap.success) throw new Error(finalCap.error);
            expect(finalCap.treeSha).toBe(startCap.treeSha);
            expect(finalCap.commitSha).not.toBe(startCap.commitSha);

            // 1. Seeded commit SHAs (daemon host_scm.checkpoint_v1 path) -> 0 git spawns!
            vi.mocked(spawn).mockClear();
            const diffSeeded = await gitCheckpointAdapter.diff({
                context,
                baseRef: refs.messageStart!,
                finalRef: refs.turnFinal!,
                baseRefSource: 'message_start',
                attributionScope: 'unknown',
                baseCommitSha: startCap.commitSha,
                finalCommitSha: finalCap.commitSha,
            });
            expect(diffSeeded).toMatchObject({
                success: true,
                files: [],
                contentConfidence: 'exact',
                receipts: [{ id: 'checkpoint.diff_computed', ref: refs.turnFinal!.ref }],
            });
            expect(countGitSpawns()).toBe(0);

            // 2. Unseeded refs (direct local path) -> 0 git spawns!
            vi.mocked(spawn).mockClear();
            const diffUnseeded = await gitCheckpointAdapter.diff({
                context,
                baseRef: refs.messageStart!,
                finalRef: refs.turnFinal!,
                baseRefSource: 'message_start',
                attributionScope: 'unknown',
            });
            expect(diffUnseeded).toMatchObject({
                success: true,
                files: [],
                contentConfidence: 'exact',
            });
            expect(countGitSpawns()).toBe(0);

            // 3. Real edit -> falls through cleanly to git diff and returns exact diff
            writeFileSync(join(repoRoot, 'a.txt'), 'hello edited\n');
            const refsEdited = buildRepositoryCheckpointRefs({ scopeId: `p3-diff:${repoRoot}`, messageId: 'm1', turnId: 't2' });
            const editedCap = await gitCheckpointAdapter.capture({ context, checkpointRef: refsEdited.turnFinal! });
            expect(editedCap.success).toBe(true);
            if (!editedCap.success) throw new Error(editedCap.error);
            expect(editedCap.treeSha).not.toBe(startCap.treeSha);

            const diffEdited = await gitCheckpointAdapter.diff({
                context,
                baseRef: refs.messageStart!,
                finalRef: refsEdited.turnFinal!,
                baseRefSource: 'message_start',
                attributionScope: 'unknown',
                baseCommitSha: startCap.commitSha,
                finalCommitSha: editedCap.commitSha,
            });
            expect(diffEdited.success).toBe(true);
            if (!diffEdited.success) throw new Error(diffEdited.error);
            expect(diffEdited.files).toHaveLength(1);
            expect(diffEdited.files[0]?.filePath).toBe('a.txt');
            expect(diffEdited.files[0]?.unifiedDiff).toContain('+hello edited');
        } finally {
            rmSync(repoRoot, { recursive: true, force: true });
        }
    });
});

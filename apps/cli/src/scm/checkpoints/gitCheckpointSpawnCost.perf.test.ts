import { describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'child_process';
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gitCheckpointAdapter, resolveGitCheckpointBackendContext } from './gitCheckpointAdapter';
import { buildRepositoryCheckpointRefs } from './refs';
import { applyGitIdentity, runWithGitIdentity } from '../gitIdentity';

// Observe the OS process boundary without replacing Git or the real SCM runtime.
vi.mock('child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('child_process')>();
    return { ...actual, spawn: vi.fn(actual.spawn) };
});

function git(cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv): string {
    return execFileSync('git', [...args], {
        cwd,
        env: env ?? process.env,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
    }).trim();
}

function computeOracleTreeSha(repoRoot: string): string {
    const tempDir = mkdtempSync(join(tmpdir(), 'happier-ckpt-oracle-'));
    const tempIndex = join(tempDir, 'index');
    try {
        const sourceIndexPath = git(repoRoot, ['rev-parse', '--git-path', 'index']);
        const resolvedSourceIndex = sourceIndexPath.startsWith('/') ? sourceIndexPath : join(repoRoot, sourceIndexPath);
        const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: tempIndex, GIT_NO_REPLACE_OBJECTS: '1' };
        try {
            const st = statSync(resolvedSourceIndex);
            writeFileSync(tempIndex, readFileSync(resolvedSourceIndex));
            utimesSync(tempIndex, st.atime, st.mtime);
        } catch {
            git(repoRoot, ['read-tree', '--empty'], env);
        }
        git(repoRoot, ['-c', 'core.splitIndex=false', 'add', '-A', '--', '.'], env);
        return git(repoRoot, ['-c', 'core.splitIndex=false', 'write-tree'], env);
    } finally {
        rmSync(tempDir, { recursive: true, force: true });
    }
}

describe('C1 git checkpoint spawn cost and parity contract', () => {
    it('reduces warm unchanged checkpoint capture to <=1 git spawn and warm edited capture to <=3 git spawns with 100% tree-OID and git-fsck parity', async () => {
        const repoRoot = mkdtempSync(join(tmpdir(), 'happier-ckpt-spawn-cost-'));
        try {
            git(repoRoot, ['init', '-q']);
            git(repoRoot, ['config', 'user.name', 'Test']);
            git(repoRoot, ['config', 'user.email', 'test@example.test']);

            const oldTime = new Date(Date.now() - 60_000);
            for (let i = 0; i < 40; i++) {
                const filePath = join(repoRoot, `file-${String(i).padStart(2, '0')}.txt`);
                writeFileSync(filePath, `base-${i}\n`);
                utimesSync(filePath, oldTime, oldTime);
            }
            git(repoRoot, ['add', '-A']);
            git(repoRoot, ['commit', '-qm', 'initial']);

            // Dirty + untracked working tree with settled timestamps.
            writeFileSync(join(repoRoot, 'file-00.txt'), 'dirty-v1\n');
            utimesSync(join(repoRoot, 'file-00.txt'), oldTime, oldTime);
            writeFileSync(join(repoRoot, 'untracked-00.txt'), 'untracked-v1\n');
            utimesSync(join(repoRoot, 'untracked-00.txt'), oldTime, oldTime);

            const context = await resolveGitCheckpointBackendContext({ cwd: repoRoot, workingDirectory: repoRoot });
            expect(context?.checkpointGitPaths?.index).toBeTruthy();
            if (!context) throw new Error('expected git context');

            const countGitSpawns = () =>
                vi.mocked(spawn).mock.calls.filter(([cmd]) => String(cmd).endsWith('git')).length;

            // Capture 1 (cold, inside runWithGitIdentity scope so identity probe waste is also exercised):
            vi.mocked(spawn).mockClear();
            const refs1 = buildRepositoryCheckpointRefs({ scopeId: `spawn-cost:${repoRoot}`, messageId: 'm1', turnId: 't1' });
            const cap1 = await runWithGitIdentity({ person: null, isCustodian: true }, () =>
                gitCheckpointAdapter.capture({ context, checkpointRef: refs1.messageStart! }),
            );
            const coldSpawns = countGitSpawns();
            expect(cap1.success).toBe(true);
            if (!cap1.success) throw new Error(cap1.error);
            expect(cap1.treeSha).toBe(computeOracleTreeSha(repoRoot));
            expect(coldSpawns).toBeLessThanOrEqual(2);

            // Clamp cached index slightly in the past to simulate settled warm next turn.
            const cacheIndexPath = join(repoRoot, '.git', 'happier-checkpoint-index');
            const cacheMetaPath = join(repoRoot, '.git', 'happier-checkpoint-index.meta.json');
            const settledCacheTime = new Date(Date.now() - 10_000);
            utimesSync(cacheIndexPath, settledCacheTime, settledCacheTime);
            const meta = JSON.parse(readFileSync(cacheMetaPath, 'utf8'));
            const cacheStat = statSync(cacheIndexPath);
            meta.cacheIndex = { ino: cacheStat.ino, size: cacheStat.size, mtimeMs: cacheStat.mtimeMs };
            writeFileSync(cacheMetaPath, JSON.stringify(meta));

            // Capture 2 (warm unchanged): MUST spawn <= 1 git subprocess (`git add` ONLY)!
            vi.mocked(spawn).mockClear();
            const refs2 = buildRepositoryCheckpointRefs({ scopeId: `spawn-cost:${repoRoot}`, messageId: 'm2', turnId: 't2' });
            const cap2 = await runWithGitIdentity({ person: null, isCustodian: true }, () =>
                gitCheckpointAdapter.capture({ context, checkpointRef: refs2.messageStart! }),
            );
            const warmUnchangedSpawns = countGitSpawns();
            expect(cap2.success).toBe(true);
            if (!cap2.success) throw new Error(cap2.error);
            expect(cap2.treeSha).toBe(cap1.treeSha);
            expect(cap2.treeSha).toBe(computeOracleTreeSha(repoRoot));
            expect(warmUnchangedSpawns).toBeLessThanOrEqual(1);
            expect(git(repoRoot, ['rev-parse', '--verify', `${refs2.messageStart!.ref}^{commit}`])).toBe(cap2.commitSha);
            expect(git(repoRoot, ['rev-parse', '--verify', `${refs2.messageStart!.ref}^{tree}`])).toBe(cap2.treeSha);

            // Capture 3 (warm edited: 1 tracked modified + 1 new untracked): MUST spawn <= 3 git subprocesses!
            writeFileSync(join(repoRoot, 'file-01.txt'), 'edited-turn-2\n');
            writeFileSync(join(repoRoot, 'brand-new.txt'), 'new-turn-2\n');
            vi.mocked(spawn).mockClear();
            const refs3 = buildRepositoryCheckpointRefs({ scopeId: `spawn-cost:${repoRoot}`, messageId: 'm3', turnId: 't3' });
            const cap3 = await runWithGitIdentity({ person: null, isCustodian: true }, () =>
                gitCheckpointAdapter.capture({ context, checkpointRef: refs3.messageStart! }),
            );
            const warmEditedSpawns = countGitSpawns();
            expect(cap3.success).toBe(true);
            if (!cap3.success) throw new Error(cap3.error);
            expect(cap3.treeSha).toBe(computeOracleTreeSha(repoRoot));
            expect(warmEditedSpawns).toBeLessThanOrEqual(3);
            expect(git(repoRoot, ['rev-parse', '--verify', `${refs3.messageStart!.ref}^{commit}`])).toBe(cap3.commitSha);

            // Real Git diff between checkpoints and full repository integrity check (`git fsck --strict`).
            const diffOut = git(repoRoot, ['diff', '--name-only', cap2.commitSha, cap3.commitSha]).split('\n').sort();
            expect(diffOut).toEqual(['brand-new.txt', 'file-01.txt']);
            const fsckOut = git(repoRoot, ['fsck', '--strict']);
            expect(fsckOut).not.toMatch(/error|corrupt|missing|bad/i);
        } finally {
            rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('falls back cleanly to git commit-tree and update-ref when core.sharedRepository is configured', async () => {
        const repoRoot = mkdtempSync(join(tmpdir(), 'happier-ckpt-fallback-'));
        try {
            git(repoRoot, ['init', '-q']);
            git(repoRoot, ['config', 'user.name', 'Test']);
            git(repoRoot, ['config', 'user.email', 'test@example.test']);
            git(repoRoot, ['config', 'core.sharedRepository', 'group']);
            writeFileSync(join(repoRoot, 'a.txt'), 'hello\n');
            git(repoRoot, ['add', '-A']);
            git(repoRoot, ['commit', '-qm', 'init']);

            const context = await resolveGitCheckpointBackendContext({ cwd: repoRoot, workingDirectory: repoRoot });
            if (!context) throw new Error('expected git context');
            vi.mocked(spawn).mockClear();
            const refs = buildRepositoryCheckpointRefs({ scopeId: `fallback:${repoRoot}`, messageId: 'm1' });
            const cap = await gitCheckpointAdapter.capture({ context, checkpointRef: refs.messageStart! });
            expect(cap.success).toBe(true);
            if (!cap.success) throw new Error(cap.error);
            expect(cap.treeSha).toBe(computeOracleTreeSha(repoRoot));
            // Must have fallen back to git commit-tree + update-ref under core.sharedRepository.
            const gitArgs = vi.mocked(spawn).mock.calls
                .filter(([cmd]) => String(cmd).endsWith('git'))
                .map(([, args]) => (Array.isArray(args) ? args.join(' ') : ''));
            expect(gitArgs.some(a => a.includes('commit-tree'))).toBe(true);
            expect(gitArgs.some(a => a.includes('update-ref'))).toBe(true);
        } finally {
            rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('skips git identity probes in applyGitIdentity when all four author/committer env vars are already supplied', async () => {
        const probe = vi.fn(async () => ({
            success: true,
            stdout: 'Should Not Run <no@example.test> 1700000000 +0000\n',
            stderr: '',
            exitCode: 0,
        }));
        const command = {
            bin: 'git',
            cwd: '/tmp',
            args: ['commit-tree', 'a'.repeat(40)],
            env: {
                GIT_AUTHOR_NAME: 'Happier Checkpoint',
                GIT_AUTHOR_EMAIL: 'checkpoint@happier.dev',
                GIT_COMMITTER_NAME: 'Happier Checkpoint',
                GIT_COMMITTER_EMAIL: 'checkpoint@happier.dev',
            },
        };
        const resolved = await runWithGitIdentity({ person: null, isCustodian: true }, () =>
            applyGitIdentity(command, probe),
        );
        expect(probe).not.toHaveBeenCalled();
        expect(resolved).toBe(command);
    });

    it('writes valid loose commits and refs into commonGitDir for linked worktrees with <=1 warm unchanged spawn and git-fsck parity', async () => {
        const repoRoot = mkdtempSync(join(tmpdir(), 'happier-ckpt-wt-cost-main-'));
        const wtRoot = mkdtempSync(join(tmpdir(), 'happier-ckpt-wt-cost-linked-'));
        rmSync(wtRoot, { recursive: true, force: true });
        try {
            git(repoRoot, ['init', '-q']);
            git(repoRoot, ['config', 'user.name', 'Test']);
            git(repoRoot, ['config', 'user.email', 'test@example.test']);
            const oldTime = new Date(Date.now() - 60_000);
            writeFileSync(join(repoRoot, 'base.txt'), 'base\n');
            utimesSync(join(repoRoot, 'base.txt'), oldTime, oldTime);
            git(repoRoot, ['add', '-A']);
            git(repoRoot, ['commit', '-qm', 'init']);
            git(repoRoot, ['worktree', 'add', '-q', '-b', 'wt-spawn-cost', wtRoot]);
            utimesSync(join(wtRoot, 'base.txt'), oldTime, oldTime);

            writeFileSync(join(wtRoot, 'wt-dirty.txt'), 'wt-v1\n');
            utimesSync(join(wtRoot, 'wt-dirty.txt'), oldTime, oldTime);

            const wtCtx = await resolveGitCheckpointBackendContext({ cwd: wtRoot, workingDirectory: wtRoot });
            if (!wtCtx) throw new Error('expected worktree git context');

            const countGitSpawns = () =>
                vi.mocked(spawn).mock.calls.filter(([cmd]) => String(cmd).endsWith('git')).length;

            // Cold worktree capture (<=2 spawns).
            vi.mocked(spawn).mockClear();
            const refs1 = buildRepositoryCheckpointRefs({ scopeId: `wt-cost:${wtRoot}`, messageId: 'm1' });
            const cap1 = await gitCheckpointAdapter.capture({ context: wtCtx, checkpointRef: refs1.messageStart! });
            expect(cap1.success).toBe(true);
            if (!cap1.success) throw new Error(cap1.error);
            expect(cap1.treeSha).toBe(computeOracleTreeSha(wtRoot));
            expect(countGitSpawns()).toBeLessThanOrEqual(2);

            // Settle cache index mtime in linked worktree gitdir and capture warm unchanged (<=1 spawn).
            const wtGitDir = git(wtRoot, ['rev-parse', '--git-dir']);
            const absWtGitDir = wtGitDir.startsWith('/') ? wtGitDir : join(wtRoot, wtGitDir);
            const wtCacheIndex = join(absWtGitDir, 'happier-checkpoint-index');
            const wtCacheMeta = join(absWtGitDir, 'happier-checkpoint-index.meta.json');
            const settledTime = new Date(Date.now() - 10_000);
            utimesSync(wtCacheIndex, settledTime, settledTime);
            const wtMeta = JSON.parse(readFileSync(wtCacheMeta, 'utf8'));
            const st = statSync(wtCacheIndex);
            wtMeta.cacheIndex = { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs };
            writeFileSync(wtCacheMeta, JSON.stringify(wtMeta));

            vi.mocked(spawn).mockClear();
            const refs2 = buildRepositoryCheckpointRefs({ scopeId: `wt-cost:${wtRoot}`, messageId: 'm2' });
            const cap2 = await gitCheckpointAdapter.capture({ context: wtCtx, checkpointRef: refs2.messageStart! });
            expect(cap2.success).toBe(true);
            if (!cap2.success) throw new Error(cap2.error);
            expect(cap2.treeSha).toBe(cap1.treeSha);
            expect(countGitSpawns()).toBeLessThanOrEqual(1);
            expect(git(wtRoot, ['rev-parse', '--verify', `${refs2.messageStart!.ref}^{commit}`])).toBe(cap2.commitSha);
            expect(git(repoRoot, ['rev-parse', '--verify', `${refs2.messageStart!.ref}^{commit}`])).toBe(cap2.commitSha);
            expect(git(repoRoot, ['fsck', '--strict'])).not.toMatch(/error|corrupt|missing|bad/i);
        } finally {
            try { git(repoRoot, ['worktree', 'remove', '--force', wtRoot]); } catch {}
            rmSync(wtRoot, { recursive: true, force: true });
            rmSync(repoRoot, { recursive: true, force: true });
        }
    });
});

import { describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'child_process';
import {
    chmodSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    unlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gitCheckpointAdapter } from './gitCheckpointAdapter';
import { buildRepositoryCheckpointRefs } from './refs';

// Observe the OS boundary without replacing Git or the real SCM runtime.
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

/** Reference oracle: fresh copy of `.git/index` + `git -c core.splitIndex=false add -A -- .` + `write-tree`. */
function computeOracleTreeSha(repoRoot: string): string {
    const tempDir = mkdtempSync(join(tmpdir(), 'happier-ckpt-oracle-'));
    const tempIndex = join(tempDir, 'index');
    try {
        const sourceIndexPath = git(repoRoot, ['rev-parse', '--git-path', 'index']);
        const resolvedSourceIndex = sourceIndexPath.startsWith('/') ? sourceIndexPath : join(repoRoot, sourceIndexPath);
        const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: tempIndex, GIT_NO_REPLACE_OBJECTS: '1' };
        try {
            const st = statSync(resolvedSourceIndex);
            const bytes = readFileSync(resolvedSourceIndex);
            writeFileSync(tempIndex, bytes);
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

describe('git repository checkpoint index cache', () => {
    it('reuses cached checkpoint stat entries for unchanged dirty and untracked files across captures without mutating .git/index', async () => {
        const repoRoot = mkdtempSync(join(tmpdir(), 'happier-ckpt-cache-cost-'));
        try {
            git(repoRoot, ['init', '-q']);
            git(repoRoot, ['config', 'user.name', 'Test']);
            git(repoRoot, ['config', 'user.email', 'test@example.test']);

            const oldTime = new Date(Date.now() - 60_000);
            for (let i = 0; i < 400; i++) {
                const filePath = join(repoRoot, `tracked-${String(i).padStart(4, '0')}.txt`);
                writeFileSync(filePath, `base-${i}\n`);
                utimesSync(filePath, oldTime, oldTime);
            }
            git(repoRoot, ['add', '-A']);
            git(repoRoot, ['commit', '-qm', 'initial']);

            // Create 100 unstaged modified tracked files + 100 untracked files with settled timestamps.
            for (let i = 0; i < 100; i++) {
                const modPath = join(repoRoot, `tracked-${String(i).padStart(4, '0')}.txt`);
                writeFileSync(modPath, `modified-${i}-payload\n`);
                utimesSync(modPath, oldTime, oldTime);

                const untrackedPath = join(repoRoot, `untracked-${String(i).padStart(4, '0')}.txt`);
                writeFileSync(untrackedPath, `untracked-${i}-payload\n`);
                utimesSync(untrackedPath, oldTime, oldTime);
            }

            const userIndexPath = join(repoRoot, '.git', 'index');
            const initialUserIndex = readFileSync(userIndexPath);

            // Observe the actual temporary index seeded BEFORE `git add` runs on each capture.
            const preAddUntrackedCounts: number[] = [];
            const preAddDirtyDiffCounts: number[] = [];
            const spawnImplementation = vi.mocked(spawn).getMockImplementation()!;
            vi.mocked(spawn).mockImplementation((...args) => {
                const [, commandArgs, options] = args;
                if (
                    options?.cwd === repoRoot
                    && Array.isArray(commandArgs)
                    && commandArgs.includes('add')
                    && options.env?.GIT_INDEX_FILE
                ) {
                    const env = { ...process.env, ...options.env };
                    const untrackedInSeed = git(repoRoot, ['ls-files', '--others', '--exclude-standard'], env)
                        .split('\n')
                        .filter(Boolean).length;
                    const dirtyInSeed = git(repoRoot, ['diff-files', '--name-only'], env)
                        .split('\n')
                        .filter(Boolean).length;
                    preAddUntrackedCounts.push(untrackedInSeed);
                    preAddDirtyDiffCounts.push(dirtyInSeed);
                }
                return spawnImplementation(...args);
            });

            try {
            const context = {
                cwd: repoRoot,
                projectKey: repoRoot,
                detection: { isRepo: true, rootPath: repoRoot, mode: '.git' as const },
            };
            const refs1 = buildRepositoryCheckpointRefs({ scopeId: `cache-cost:${repoRoot}`, messageId: 'm1', turnId: 't1' });
            const refs2 = buildRepositoryCheckpointRefs({ scopeId: `cache-cost:${repoRoot}`, messageId: 'm2', turnId: 't2' });

            // Capture #1 (cold): seeds from `.git/index`, sees 100 dirty + 100 untracked.
            const cap1 = await gitCheckpointAdapter.capture({ context, checkpointRef: refs1.messageStart! });
            expect(cap1.success).toBe(true);
            if (!cap1.success) throw new Error(cap1.error);
            expect(cap1.treeSha).toBe(computeOracleTreeSha(repoRoot));
            expect(preAddUntrackedCounts[0]).toBe(100);
            expect(preAddDirtyDiffCounts[0]).toBe(100);

            // Capture #2 (warm, nothing changed): seeded from cached checkpoint index -> 0 dirty, 0 untracked!
            const cap2 = await gitCheckpointAdapter.capture({ context, checkpointRef: refs1.turnFinal! });
            expect(cap2.success).toBe(true);
            if (!cap2.success) throw new Error(cap2.error);
            expect(cap2.treeSha).toBe(cap1.treeSha);
            expect(preAddUntrackedCounts[1]).toBe(0);
            expect(preAddDirtyDiffCounts[1]).toBe(0);

            // Capture #3 (warm, 1 file modified + 1 untracked added + 1 deleted): ONLY those 3 paths are dirty/untracked in seed!
            writeFileSync(join(repoRoot, 'tracked-0005.txt'), 'turn2-edit\n');
            writeFileSync(join(repoRoot, 'brand-new-turn2.txt'), 'turn2-new\n');
            unlinkSync(join(repoRoot, 'untracked-0009.txt'));

            const cap3 = await gitCheckpointAdapter.capture({ context, checkpointRef: refs2.messageStart! });
            expect(cap3.success).toBe(true);
            if (!cap3.success) throw new Error(cap3.error);
            expect(cap3.treeSha).toBe(computeOracleTreeSha(repoRoot));
            expect(preAddUntrackedCounts[2]).toBe(1);
            expect(preAddDirtyDiffCounts[2]).toBe(2); // 1 modified + 1 deleted

            // User's `.git/index` MUST remain byte-for-byte untouched!
            expect(readFileSync(userIndexPath)).toEqual(initialUserIndex);
            } finally {
                vi.mocked(spawn).mockImplementation(spawnImplementation).mockClear();
            }
        } finally {
            rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('matches oracle tree OID across racy-git edits, nested .gitignore, .git/info/exclude, .git/index mutations, pruned anchors, and special filenames', async () => {
        const repoRoot = mkdtempSync(join(tmpdir(), 'happier-ckpt-cache-parity-'));
        try {
            git(repoRoot, ['init', '-q']);
            git(repoRoot, ['config', 'user.name', 'Test']);
            git(repoRoot, ['config', 'user.email', 'test@example.test']);

            mkdirSync(join(repoRoot, 'nested'), { recursive: true });
            writeFileSync(join(repoRoot, '.gitignore'), 'ignored-root.txt\n');
            writeFileSync(join(repoRoot, 'base.txt'), 'v1\n');
            writeFileSync(join(repoRoot, 'tracked-ignored.txt'), 'ti-1\n');
            writeFileSync(join(repoRoot, '-dash [1] café.txt'), 'unicode-1\n');
            git(repoRoot, ['add', '-A']);
            git(repoRoot, ['add', '-f', 'tracked-ignored.txt']);
            git(repoRoot, ['commit', '-qm', 'init']);

            const context = {
                cwd: repoRoot,
                projectKey: repoRoot,
                detection: { isRepo: true, rootPath: repoRoot, mode: '.git' as const },
            };
            let seq = 0;
            const captureAndAssertParity = async (label: string) => {
                seq += 1;
                const refs = buildRepositoryCheckpointRefs({
                    scopeId: `parity:${repoRoot}`,
                    messageId: `m-${seq}`,
                });
                const result = await gitCheckpointAdapter.capture({ context, checkpointRef: refs.messageStart! });
                expect(result.success, `${label}: capture failed`).toBe(true);
                if (!result.success) throw new Error(result.error);
                const oracle = computeOracleTreeSha(repoRoot);
                expect(result.treeSha, `${label}: tree OID mismatch`).toBe(oracle);
                return result;
            };

            // 1. Dirty + untracked + ignored + unicode + spaces + chmod + symlink
            writeFileSync(join(repoRoot, 'base.txt'), 'v1\n');
            writeFileSync(join(repoRoot, 'ignored-root.txt'), 'secret-ignored\n');
            writeFileSync(join(repoRoot, 'nested', 'temp.log'), 'log-1\n');
            writeFileSync(join(repoRoot, 'space name.txt'), 'sp-1\n');
            chmodSync(join(repoRoot, '-dash [1] café.txt'), 0o755);
            symlinkSync('base.txt', join(repoRoot, 'link-to-base'));
            const first = await captureAndAssertParity('initial dirty + untracked');

            // 2. Racy-git: overwrite with SAME byte length in the SAME second immediately after capture!
            writeFileSync(join(repoRoot, 'base.txt'), 'v2\n');
            await captureAndAssertParity('racy-git same-second same-size edit');

            // 3. Nested `.gitignore` added that newly ignores previously-untracked `nested/temp.log`!
            writeFileSync(join(repoRoot, 'nested', '.gitignore'), '*.log\n');
            await captureAndAssertParity('nested .gitignore newly ignoring tracked-in-cache untracked file');

            // 4. `.git/info/exclude` edited to newly ignore `space name.txt`!
            writeFileSync(join(repoRoot, '.git', 'info', 'exclude'), 'space name.txt\n');
            await captureAndAssertParity('.git/info/exclude newly ignoring file');

            // 5. `.git/index` mutation (`git rm --cached` + `git add` + force-added ignored file)
            writeFileSync(join(repoRoot, 'ignored-root.txt'), 'now-tracked-ignored\n');
            git(repoRoot, ['add', '-f', 'ignored-root.txt']);
            const afterIndexMutation = await captureAndAssertParity('.git/index force-add mutation');

            // 6. Prune/delete the anchor ref -> cache must miss cleanly and still match oracle!
            git(repoRoot, ['update-ref', '-d', afterIndexMutation.checkpointRef.ref]);
            writeFileSync(join(repoRoot, 'after-prune.txt'), 'alive\n');
            await captureAndAssertParity('after anchor ref deletion');

            // Verify first ref wasn't corrupted.
            expect(git(repoRoot, ['rev-parse', '--verify', `${first.checkpointRef.ref}^{commit}`])).toBe(first.commitSha);
        } finally {
            rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('isolates checkpoint index caches per linked git worktree and invalidates on common-dir info/exclude changes', async () => {
        const repoRoot = mkdtempSync(join(tmpdir(), 'happier-ckpt-wt-main-'));
        const wtRoot = mkdtempSync(join(tmpdir(), 'happier-ckpt-wt-linked-'));
        rmSync(wtRoot, { recursive: true, force: true });
        try {
            git(repoRoot, ['init', '-q']);
            git(repoRoot, ['config', 'user.name', 'Test']);
            git(repoRoot, ['config', 'user.email', 'test@example.test']);
            writeFileSync(join(repoRoot, 'shared.txt'), 'base\n');
            git(repoRoot, ['add', '-A']);
            git(repoRoot, ['commit', '-qm', 'init']);
            git(repoRoot, ['worktree', 'add', '-q', '-b', 'wt-branch', wtRoot]);

            writeFileSync(join(repoRoot, 'main-only.txt'), 'main\n');
            writeFileSync(join(wtRoot, 'wt-only.txt'), 'wt\n');

            const mainCtx = { cwd: repoRoot, projectKey: repoRoot, detection: { isRepo: true, rootPath: repoRoot, mode: '.git' as const } };
            const wtCtx = { cwd: wtRoot, projectKey: wtRoot, detection: { isRepo: true, rootPath: wtRoot, mode: '.git' as const } };

            const mainRefs1 = buildRepositoryCheckpointRefs({ scopeId: `wt-main:${repoRoot}`, messageId: 'm1' });
            const wtRefs1 = buildRepositoryCheckpointRefs({ scopeId: `wt-linked:${wtRoot}`, messageId: 'm1' });
            const wtRefs2 = buildRepositoryCheckpointRefs({ scopeId: `wt-linked:${wtRoot}`, messageId: 'm2' });

            const mainCap = await gitCheckpointAdapter.capture({ context: mainCtx, checkpointRef: mainRefs1.messageStart! });
            const wtCap1 = await gitCheckpointAdapter.capture({ context: wtCtx, checkpointRef: wtRefs1.messageStart! });
            expect(mainCap.success && wtCap1.success).toBe(true);
            if (!mainCap.success || !wtCap1.success) throw new Error('capture failed');
            expect(mainCap.treeSha).toBe(computeOracleTreeSha(repoRoot));
            expect(wtCap1.treeSha).toBe(computeOracleTreeSha(wtRoot));
            expect(mainCap.treeSha).not.toBe(wtCap1.treeSha);

            // Editing common `.git/info/exclude` must invalidate the linked worktree's cached index too!
            writeFileSync(join(repoRoot, '.git', 'info', 'exclude'), 'wt-only.txt\n');
            const wtCap2 = await gitCheckpointAdapter.capture({ context: wtCtx, checkpointRef: wtRefs2.messageStart! });
            expect(wtCap2.success).toBe(true);
            if (!wtCap2.success) throw new Error(wtCap2.error);
            expect(wtCap2.treeSha).toBe(computeOracleTreeSha(wtRoot));
            expect(wtCap2.treeSha).not.toBe(wtCap1.treeSha);
        } finally {
            try { git(repoRoot, ['worktree', 'remove', '--force', wtRoot]); } catch {}
            rmSync(wtRoot, { recursive: true, force: true });
            rmSync(repoRoot, { recursive: true, force: true });
        }
    });
});

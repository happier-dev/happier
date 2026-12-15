import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';
import type { BackendRuntimeContext } from '@happier-dev/plugin-sdk/scm/backend';

import {
    createRealGitScmBackendRuntimeServices,
    runWithGitScmCommandRunner,
    runWithRealGitScmRuntime,
} from './testkit/scmRuntime.test-support.js';
import { readWorktreeStatusEnrichmentForPaths } from './worktreeStatusEnricher.js';
import { readGitRetentionFacts } from './operations/worktreeRetentionFacts.js';
import { gitHistoryEntries } from './operations/readOperations.js';
import { applyValidatedGitPatch } from './operations/applyValidatedGitPatch.js';
import { fetchVerifiedGitCommitRef } from './operations/materializeGitWorkspaceCheckout.js';

const execFile = promisify(execFileCallback);
const cleanups: Array<() => Promise<void>> = [];

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
    const { stdout } = await execFile('git', [...args], { cwd });
    return stdout.trim();
}

async function initRepo(prefix: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    await runGit(dir, ['init', '-b', 'main']);
    await runGit(dir, ['config', 'user.email', 'w84@example.test']);
    await runGit(dir, ['config', 'user.name', 'W84 Test']);
    await runGit(dir, ['config', 'core.autocrlf', 'false']);
    return dir;
}

afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((fn) => fn().catch(() => undefined)));
});

describe('W84-REVIEWS-SCM-DIFF-INDEX-P2 scm-git cost contracts', { timeout: 60_000 }, () => {
    it('C1 worktreeStatusEnricher: shares repo-wide default/remote refs & base patch-id cache and skips redundant rev-list across 6 worktrees', async () => {
        const remote = await mkdtemp(join(tmpdir(), 'w84-wt-remote-'));
        cleanups.push(() => rm(remote, { recursive: true, force: true }));
        await runGit(remote, ['init', '--bare']);

        const repo = await initRepo('w84-wt-repo-');
        await writeFile(join(repo, 'base.txt'), 'v0\n');
        await runGit(repo, ['add', 'base.txt']);
        await runGit(repo, ['commit', '-m', 'base']);
        await runGit(repo, ['remote', 'add', 'origin', remote]);
        await runGit(repo, ['push', '-u', 'origin', 'main']);
        await runGit(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);

        // Advance origin/main with 2 commits so squash-merge patch-id scan has base history.
        await writeFile(join(repo, 'base.txt'), 'v1\n');
        await runGit(repo, ['commit', '-am', 'main advance 1']);
        await runGit(repo, ['push', 'origin', 'main']);

        const wtBase = await mkdtemp(join(tmpdir(), 'w84-wt-linked-'));
        cleanups.push(() => rm(wtBase, { recursive: true, force: true }));
        const worktrees: string[] = [];
        for (let i = 0; i < 6; i += 1) {
            const wt = join(wtBase, `wt-${i}`);
            await runGit(repo, ['worktree', 'add', '-b', `feat-${i}`, wt, 'HEAD~1']);
            await writeFile(join(wt, `f-${i}.txt`), `feature ${i}\n`);
            await runGit(wt, ['add', `f-${i}.txt`]);
            await runGit(wt, ['commit', '-m', `feat ${i}`]);
            await runGit(wt, ['push', '-u', 'origin', `feat-${i}`]);
            worktrees.push(wt);
        }

        const real = createRealGitScmBackendRuntimeServices();
        let remoteHeadSpawns = 0;
        let revListCountSpawns = 0;
        let baseLogSpawns = 0;

        const entries = await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(async (input) => {
            if (input.args[0] === 'for-each-ref' && input.args.includes('refs/remotes/*/HEAD')) remoteHeadSpawns += 1;
            if (input.args[0] === 'rev-list' && input.args.includes('--count')) revListCountSpawns += 1;
            if (input.args[0] === 'log') baseLogSpawns += 1;
            return 'stdoutConsumer' in input ? real.runCommandStreaming!(input) : real.runCommand(input);
        }, () => readWorktreeStatusEnrichmentForPaths({ worktreePaths: worktrees })));

        expect(entries).toHaveLength(6);
        for (const entry of entries) {
            expect(entry.upstream).toMatch(/^origin\/feat-/);
            expect(entry.ahead).toBe(0);
            expect(entry.mergedIntoDefault).toBe(false);
        }
        // Repo-wide remote HEAD lookup runs ONCE for the shared commonDirPath, not 6x.
        expect(remoteHeadSpawns).toBe(1);
        // Tracked non-gone upstream ahead counts come from %(upstream:track), zero rev-list --count spawns.
        expect(revListCountSpawns).toBe(0);
        // The base branch's history is read ONCE for all six branches, not 6x.
        expect(baseLogSpawns).toBe(1);
    });

    it('C2 worktreeRetentionFacts: uses single refs pass and %(upstream:track) to eliminate N rev-list --count spawns across 16 tracked branches', async () => {
        const remote = await mkdtemp(join(tmpdir(), 'w84-ret-remote-'));
        cleanups.push(() => rm(remote, { recursive: true, force: true }));
        await runGit(remote, ['init', '--bare']);

        const repo = await initRepo('w84-ret-repo-');
        await writeFile(join(repo, 'a.txt'), '0\n');
        await runGit(repo, ['add', 'a.txt']);
        await runGit(repo, ['commit', '-m', 'init']);
        await runGit(repo, ['remote', 'add', 'origin', remote]);
        await runGit(repo, ['push', '-u', 'origin', 'main']);
        await runGit(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);

        for (let i = 0; i < 16; i += 1) {
            await runGit(repo, ['checkout', '-b', `b-${i}`, 'main']);
            await writeFile(join(repo, `b-${i}.txt`), `${i}\n`);
            await runGit(repo, ['add', `b-${i}.txt`]);
            await runGit(repo, ['commit', '-m', `c-${i}`]);
            await runGit(repo, ['push', '-u', 'origin', `b-${i}`]);
            if (i % 4 === 0) {
                await writeFile(join(repo, `b-${i}.txt`), `${i}-local\n`);
                await runGit(repo, ['commit', '-am', `local-${i}`]);
            }
        }
        await runGit(repo, ['checkout', 'main']);

        const real = createRealGitScmBackendRuntimeServices();
        let forEachRefSpawns = 0;
        let revListCountSpawns = 0;

        const retention = await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(async (input) => {
            if (input.args[0] === 'for-each-ref') forEachRefSpawns += 1;
            if (input.args[0] === 'rev-list' && input.args.includes('--count')) revListCountSpawns += 1;
            return real.runCommand(input);
        }, () => readGitRetentionFacts(repo, repo)));

        expect(retention?.kind).toBe('main');
        if (!retention || retention.kind !== 'main') throw new Error('expected main');
        expect(retention.losses?.unpushedBranches.map((b) => [b.name, b.ahead])).toEqual([
            ['b-0', 1],
            ['b-12', 1],
            ['b-4', 1],
            ['b-8', 1],
        ]);
        // Folded remote HEADs into all-refs for-each-ref (<= 2 total) and eliminated all 17 tracked rev-list --count spawns.
        expect(forEachRefSpawns).toBeLessThanOrEqual(2);
        expect(revListCountSpawns).toBe(0);
    });

    it('C3 applyValidatedGitPatch: batches multi-file index patch path/blob reads from 2N spawns down to <= 5 total spawns', async () => {
        const repo = await initRepo('w84-patch-repo-');
        const fileCount = 15;
        for (let i = 0; i < fileCount; i += 1) {
            await writeFile(join(repo, `file-${i}.txt`), `top\nsame-${i}\nmid-${i}\nsame-${i}\nend\n`);
        }
        await runGit(repo, ['add', '.']);
        await runGit(repo, ['commit', '-m', 'seed 15 files']);

        for (let i = 0; i < fileCount; i += 1) {
            await writeFile(join(repo, `file-${i}.txt`), `top\nsame-${i}\nmid-${i}\nupdated-${i}\nend\n`);
        }
        const { stdout: patch } = await execFile('git', ['diff', '--full-index', '--unified=0'], { cwd: repo });

        const real = createRealGitScmBackendRuntimeServices();
        let totalGitSpawns = 0;
        let showSpawns = 0;
        let numstatSpawns = 0;

        const result = await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(async (input) => {
            totalGitSpawns += 1;
            if (input.args[0] === 'show') showSpawns += 1;
            if (input.args[0] === 'apply' && input.args.includes('--numstat')) numstatSpawns += 1;
            return real.runCommand(input);
        }, () => applyValidatedGitPatch({ cwd: repo, patch, target: 'index' })));

        expect(result.success, result.error).toBe(true);
        for (let i = 0; i < fileCount; i += 1) {
            expect(await runGit(repo, ['show', `:file-${i}.txt`])).toBe(`top\nsame-${i}\nmid-${i}\nupdated-${i}\nend`);
        }
        expect(showSpawns).toBe(0);
        expect(numstatSpawns).toBe(1);
        expect(totalGitSpawns).toBeLessThanOrEqual(5);
    });

    it('C4 materializeGitWorkspaceCheckout: resolves source tip remote across 10 remotes in 1 git config spawn instead of 1+N', async () => {
        const bare = await mkdtemp(join(tmpdir(), 'w84-rem-bare-'));
        cleanups.push(() => rm(bare, { recursive: true, force: true }));
        await runGit(bare, ['init', '--bare']);

        const repo = await initRepo('w84-rem-repo-');
        await writeFile(join(repo, 'x.txt'), 'hi\n');
        await runGit(repo, ['add', 'x.txt']);
        await runGit(repo, ['commit', '-m', 'init']);
        const head = await runGit(repo, ['rev-parse', 'HEAD']);

        for (let i = 0; i < 9; i += 1) {
            await runGit(repo, ['remote', 'add', `other-${i}`, `https://example.test/org/repo-${i}.git`]);
        }
        const targetUrl = 'https://example.test/org/target.git';
        await runGit(repo, ['remote', 'add', 'target', targetUrl]);
        await runGit(repo, ['config', `url.${bare}.insteadOf`, targetUrl]);
        await runGit(repo, ['push', 'target', 'HEAD:refs/heads/main']);

        const real = createRealGitScmBackendRuntimeServices();
        let remoteDiscoverySpawns = 0;

        await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(async (input) => {
            if (input.args[0] === 'remote' || input.args[0] === 'config') {
                remoteDiscoverySpawns += 1;
            }
            return real.runCommand(input);
        }, () => fetchVerifiedGitCommitRef({
            repoRoot: repo,
            cloneUrl: targetUrl,
            ref: 'refs/heads/main',
            expectedCommitSha: head,
        })));

        expect(remoteDiscoverySpawns).toBe(1);
    });

    it('C5 gitHistoryEntries: resolves 200 demanded paths in linear time with exact commit attribution', async () => {
        const repo = await initRepo('w84-hist-repo-');
        await mkdir(join(repo, 'src'), { recursive: true });
        const paths: string[] = [];
        for (let i = 0; i < 40; i += 1) {
            const p = `src/mod-${i}.ts`;
            paths.push(p);
            await writeFile(join(repo, p), `export const v = ${i};\n`);
        }
        await runGit(repo, ['add', '.']);
        await runGit(repo, ['commit', '-m', 'seed']);
        const seedOid = await runGit(repo, ['rev-parse', 'HEAD']);

        await writeFile(join(repo, 'src/mod-7.ts'), 'export const v = 777;\n');
        await runGit(repo, ['commit', '-am', 'update 7']);
        const latestOid = await runGit(repo, ['rev-parse', 'HEAD']);

        const ctx: BackendRuntimeContext = { cwd: repo, projectKey: repo, detection: { isRepo: true, rootPath: repo, mode: '.git' } };

        // Spy on String.prototype.startsWith to enforce O(T) directory prefix lookup instead of O(T * D) linear scans.
        const origStartsWith = String.prototype.startsWith;
        let dirPrefixStartsWithCalls = 0;
        String.prototype.startsWith = function (this: string, search: string, pos?: number) {
            if (search === 'src/') dirPrefixStartsWithCalls += 1;
            return origStartsWith.call(this, search, pos);
        };
        try {
            const response = await runWithRealGitScmRuntime(() => gitHistoryEntries({
                context: ctx,
                request: { cwd: repo, folder: '', paths: ['src', ...paths] },
            }));
            expect(response.success).toBe(true);
            if (!response.success) return;
            const byPath = new Map(response.entries.map((e) => [e.path, e]));
            expect(byPath.get('src')).toMatchObject({ kind: 'commit', commit: { oid: latestOid } });
            expect(byPath.get('src/mod-7.ts')).toMatchObject({ kind: 'commit', commit: { oid: latestOid } });
            expect(byPath.get('src/mod-0.ts')).toMatchObject({ kind: 'commit', commit: { oid: seedOid } });
            // Indexed directory ancestor map does 0 startsWith(`${dir}/`) scans over tokens.
            expect(dirPrefixStartsWithCalls).toBe(0);
        } finally {
            String.prototype.startsWith = origStartsWith;
        }
    });
});

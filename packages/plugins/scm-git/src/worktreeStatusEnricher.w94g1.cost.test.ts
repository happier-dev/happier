import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { ScmWorktree } from '@happier-dev/plugin-sdk/scm';
import { afterEach, describe, expect, it } from 'vitest';

import {
    createRealGitScmBackendRuntimeServices,
    runWithGitScmCommandRunner,
    runWithRealGitScmRuntime,
} from './testkit/scmRuntime.test-support.js';
import { getGitSnapshot } from './repository.js';
import {
    enrichGitWorktreesWithStatus,
    readWorktreeStatusEnrichmentForPaths,
} from './worktreeStatusEnricher.js';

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
    await runGit(dir, ['config', 'user.email', 'w94g1@example.test']);
    await runGit(dir, ['config', 'user.name', 'W94-G1 Test']);
    await runGit(dir, ['config', 'core.autocrlf', 'false']);
    return dir;
}

afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((fn) => fn().catch(() => undefined)));
});

describe('W94-G1 worktreeStatusEnricher cost and streaming contracts', { timeout: 60_000 }, () => {
    it('enrichGitWorktreesWithStatus (summary) eliminates all discarded git subprocesses across 8 worktrees while keeping exact changeCount and lastActivityAt', async () => {
        const remote = await mkdtemp(join(tmpdir(), 'w94g1-remote-'));
        cleanups.push(() => rm(remote, { recursive: true, force: true }));
        await runGit(remote, ['init', '--bare']);

        const repo = await initRepo('w94g1-repo-');
        await writeFile(join(repo, 'base.txt'), 'v0\n');
        await writeFile(join(repo, 'tracked.txt'), 'seed\n');
        await runGit(repo, ['add', '.']);
        await runGit(repo, ['commit', '-m', 'base']);
        await runGit(repo, ['remote', 'add', 'origin', remote]);
        await runGit(repo, ['push', '-u', 'origin', 'main']);
        await runGit(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);

        // Advance main so unmerged branches diverge from origin/main and would trigger patch-id scans in full mode.
        await writeFile(join(repo, 'base.txt'), 'v1\n');
        await runGit(repo, ['commit', '-am', 'main advance 1']);
        await runGit(repo, ['push', 'origin', 'main']);

        const wtBase = await mkdtemp(join(tmpdir(), 'w94g1-linked-'));
        cleanups.push(() => rm(wtBase, { recursive: true, force: true }));

        const worktrees: ScmWorktree[] = [
            { path: repo, branch: 'main', isCurrent: true, isMain: true },
        ];
        const expectedChangeCount = new Map<string, number>([[repo, 0]]);

        for (let i = 0; i < 7; i += 1) {
            const wt = join(wtBase, `wt-${i}`);
            await runGit(repo, ['worktree', 'add', '-b', `feat-${i}`, wt, 'HEAD~1']);
            await writeFile(join(wt, `feat-${i}.txt`), `feature ${i}\n`);
            await runGit(wt, ['add', `feat-${i}.txt`]);
            await runGit(wt, ['commit', '-m', `feat ${i}`]);
            if (i % 2 === 0) {
                // Tracked upstream branch (would run for-each-ref + merge-base + patch-id in full mode).
                await runGit(wt, ['push', '-u', 'origin', `feat-${i}`]);
            }
            // Untracked-upstream branches (odd i) also trigger rev-list --count in full mode.
            if (i === 1) {
                await runGit(repo, ['worktree', 'lock', '--reason', 'locked-by-user', wt]);
            }
            const dirtyFiles = i % 3;
            for (let d = 0; d < dirtyFiles; d += 1) {
                await writeFile(join(wt, `dirty-${d}.txt`), `dirty ${i}-${d}\n`);
            }
            worktrees.push({ path: wt, branch: `feat-${i}`, isCurrent: false, isMain: false });
            expectedChangeCount.set(wt, dirtyFiles);
        }

        // Reference full enrichment lastActivityAt values for exactness comparison.
        const fullEntries = await runWithRealGitScmRuntime(() =>
            readWorktreeStatusEnrichmentForPaths({ worktreePaths: worktrees.map((w) => w.path) }),
        );
        const expectedLastActivityAt = new Map(fullEntries.map((entry) => [entry.path, entry.lastActivityAt]));

        const real = createRealGitScmBackendRuntimeServices();
        const invokedCommands: string[][] = [];

        const enriched = await runWithRealGitScmRuntime(() =>
            runWithGitScmCommandRunner(async (input) => {
                invokedCommands.push([...input.args]);
                return 'stdoutConsumer' in input
                    ? real.runCommandStreaming!(input)
                    : real.runCommand(input);
            }, () => enrichGitWorktreesWithStatus({
                worktrees,
                includeWorktreeStatus: true,
            })),
        );

        const countBySubcommand = (predicate: (args: readonly string[]) => boolean): number =>
            invokedCommands.filter(predicate).length;

        const lsFilesCount = countBySubcommand((args) => args[0] === 'ls-files');
        const forEachRefCount = countBySubcommand((args) => args[0] === 'for-each-ref');
        const revListCount = countBySubcommand((args) => args[0] === 'rev-list');
        const mergeBaseCount = countBySubcommand((args) => args[0] === 'merge-base');
        const cherryCount = countBySubcommand((args) => args[0] === 'cherry');
        const diffCount = countBySubcommand((args) => args[0] === 'diff');
        const patchIdCount = countBySubcommand((args) => args[0] === 'patch-id');
        const logPatchCount = countBySubcommand((args) => args[0] === 'log' && args.includes('-p'));

        console.log(
            `[W94-G1 telemetry] worktrees=${worktrees.length} totalGitSpawns=${invokedCommands.length}`
            + ` lsFiles=${lsFilesCount} forEachRef=${forEachRefCount} revList=${revListCount}`
            + ` mergeBase=${mergeBaseCount} cherry=${cherryCount} diff=${diffCount}`
            + ` patchId=${patchIdCount} logP=${logPatchCount}`,
        );

        expect(enriched).toHaveLength(worktrees.length);
        for (const worktree of enriched) {
            expect(worktree.changeCount).toBe(expectedChangeCount.get(worktree.path));
            expect(worktree.lastActivityAt).toBe(expectedLastActivityAt.get(worktree.path));
            expect(worktree.lastActivityAt).toBeGreaterThan(0);
        }

        expect(lsFilesCount).toBe(0);
        expect(forEachRefCount).toBe(0);
        expect(revListCount).toBe(0);
        expect(mergeBaseCount).toBe(0);
        expect(cherryCount).toBe(0);
        expect(diffCount).toBe(0);
        expect(patchIdCount).toBe(0);
        expect(logPatchCount).toBe(0);
        // Per worktree in summary mode: 1 status + 5 checkoutIdentity + 1 reflog = 7 spawns (56 for 8 worktrees).
        expect(invokedCommands.length).toBeLessThanOrEqual(worktrees.length * 7);
    });

    it('a snapshot with worktree status starts one process per further worktree', async () => {
        const repo = await initRepo('w94g1-snapshot-');
        await writeFile(join(repo, 'a.txt'), 'a\n');
        await runGit(repo, ['add', '.']);
        await runGit(repo, ['commit', '-m', 'init']);
        const linkedRoot = await mkdtemp(join(tmpdir(), 'w94g1-snapshot-linked-'));
        cleanups.push(() => rm(linkedRoot, { recursive: true, force: true }));
        const measure = async () => {
            const real = createRealGitScmBackendRuntimeServices();
            let launches = 0;
            const response = await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(async (input) => {
                launches += 1;
                return 'stdoutConsumer' in input ? real.runCommandStreaming!(input) : real.runCommand(input);
            }, () => getGitSnapshot({
                context: { cwd: repo, projectKey: repo, detection: { isRepo: true, rootPath: repo, mode: '.git' } },
                request: { includeWorktreeStatus: true },
            })));
            return { launches, worktrees: response.snapshot?.repo.worktrees ?? [] };
        };
        const add = async (name: string) => {
            await runGit(repo, ['worktree', 'add', '-b', name, join(linkedRoot, name)]);
            await writeFile(join(linkedRoot, name, 'new.txt'), name);
        };
        await add('one');
        const before = await measure();
        for (const name of ['two', 'three', 'four']) await add(name);
        const after = await measure();
        expect(after.launches - before.launches).toBe(3);
        expect(after.worktrees).toHaveLength(5);
        for (const worktree of after.worktrees) {
            expect(worktree.changeCount).toBe(worktree.isMain ? 0 : 1);
            expect(worktree.lastActivityAt).toBeGreaterThan(0);
        }
    });

    it('readWorktreeStatusEnrichmentForPaths (full) streams ls-files --stage -z via stdoutConsumer and stops immediately on first 160000 entry across chunk boundaries', async () => {
        const repo = await initRepo('w94g1-stream-chunk-');
        await writeFile(join(repo, 'README.md'), 'hello\n');
        await runGit(repo, ['add', 'README.md']);
        await runGit(repo, ['commit', '-m', 'init']);
        const headSha = await runGit(repo, ['rev-parse', 'HEAD']);

        const real = createRealGitScmBackendRuntimeServices();
        let lsFilesUsedStreaming = false;
        let chunksConsumed = 0;
        let stoppedOnChunkIndex = -1;

        const chunks: Uint8Array[] = [
            // False-positive filename containing "160000 " inside a regular 100644 entry must NOT stop.
            Buffer.from(`100644 ${headSha} 0\tdir/160000 not-a-submodule.txt\0`, 'utf8'),
            // Split "160000 " across two chunks to test cross-chunk boundary state machine.
            Buffer.from('160', 'utf8'),
            Buffer.from(`000 ${headSha} 0\tsub/mod\0`, 'utf8'),
            // Trailing entries that must NEVER be read once the first submodule triggers 'stop'.
            ...Array.from({ length: 50 }, (_, index) =>
                Buffer.from(`100644 ${headSha} 0\ttrailing-${index}.txt\0`, 'utf8'),
            ),
        ];

        const [entry] = await runWithRealGitScmRuntime(() =>
            runWithGitScmCommandRunner(async (input) => {
                if (input.args[0] === 'ls-files' && input.args.includes('--stage')) {
                    if ('stdoutConsumer' in input) {
                        lsFilesUsedStreaming = true;
                        for (let index = 0; index < chunks.length; index += 1) {
                            chunksConsumed += 1;
                            const disposition = input.stdoutConsumer(chunks[index]!);
                            if (disposition === 'stop') {
                                stoppedOnChunkIndex = index;
                                return {
                                    success: true,
                                    stdout: '',
                                    stderr: '',
                                    exitCode: 0,
                                    stoppedEarly: true,
                                };
                            }
                        }
                        return { success: true, stdout: '', stderr: '', exitCode: 0, stoppedEarly: false };
                    }
                    // Unmodified HEAD buffered path (no stdoutConsumer).
                    return {
                        success: true,
                        stdout: Buffer.concat(chunks).toString('utf8'),
                        stderr: '',
                        exitCode: 0,
                    };
                }
                return 'stdoutConsumer' in input
                    ? real.runCommandStreaming!(input)
                    : real.runCommand(input);
            }, () => readWorktreeStatusEnrichmentForPaths({ worktreePaths: [repo] })),
        );

        expect(lsFilesUsedStreaming).toBe(true);
        expect(stoppedOnChunkIndex).toBe(2);
        expect(chunksConsumed).toBe(3);
        expect(entry).toMatchObject({
            path: repo,
            changeCount: 0,
            hasSubmodules: true,
            headOid: headSha,
            isLocked: false,
        });
    });

    it('readWorktreeStatusEnrichmentForPaths (full) stops real git ls-files --stage -z early on a real 160000 gitlink via host streaming', async () => {
        const repo = await initRepo('w94g1-real-submod-');
        await writeFile(join(repo, 'seed.txt'), 'seed\n');
        await runGit(repo, ['add', 'seed.txt']);
        await runGit(repo, ['commit', '-m', 'seed']);
        const headSha = await runGit(repo, ['rev-parse', 'HEAD']);

        // Add hundreds of regular tracked files first, then stage a real 160000 gitlink entry sorting first.
        await Promise.all(
            Array.from({ length: 300 }, (_, i) =>
                writeFile(join(repo, `z-file-${String(i).padStart(4, '0')}.txt`), `body-${i}\n`),
            ),
        );
        await runGit(repo, ['add', '.']);
        await runGit(repo, ['update-index', '--add', '--cacheinfo', `160000,${headSha},a-submodule`]);
        expect(await runGit(repo, ['ls-files', '--stage', 'a-submodule'])).toContain('160000 ');

        const real = createRealGitScmBackendRuntimeServices();
        let lsFilesUsedStreaming = false;
        let lsFilesStoppedEarly: boolean | undefined;
        let consumerReturnedStop = false;

        const [entry] = await runWithRealGitScmRuntime(() =>
            runWithGitScmCommandRunner(async (input) => {
                if (input.args[0] === 'ls-files' && input.args.includes('--stage')) {
                    if ('stdoutConsumer' in input) {
                        lsFilesUsedStreaming = true;
                        const result = await real.runCommandStreaming!({
                            ...input,
                            stdoutConsumer(chunk) {
                                const disposition = input.stdoutConsumer(chunk);
                                if (disposition === 'stop') consumerReturnedStop = true;
                                return disposition;
                            },
                        });
                        lsFilesStoppedEarly = result.stoppedEarly;
                        return result;
                    }
                    return real.runCommand(input);
                }
                return 'stdoutConsumer' in input
                    ? real.runCommandStreaming!(input)
                    : real.runCommand(input);
            }, () => readWorktreeStatusEnrichmentForPaths({ worktreePaths: [repo] })),
        );

        expect(lsFilesUsedStreaming).toBe(true);
        expect(consumerReturnedStop).toBe(true);
        expect(lsFilesStoppedEarly).toBe(true);
        expect(entry?.hasSubmodules).toBe(true);
    });

    it('readWorktreeStatusEnrichmentForPaths (full) preserves exact hasSubmodules=false and full merge/ahead/locked fields when no submodule exists', async () => {
        const remote = await mkdtemp(join(tmpdir(), 'w94g1-full-remote-'));
        cleanups.push(() => rm(remote, { recursive: true, force: true }));
        await runGit(remote, ['init', '--bare']);

        const repo = await initRepo('w94g1-full-repo-');
        await writeFile(join(repo, '160000 fake-file.txt'), 'not a submodule\n');
        await runGit(repo, ['add', '.']);
        await runGit(repo, ['commit', '-m', 'base']);
        await runGit(repo, ['remote', 'add', 'origin', remote]);
        await runGit(repo, ['push', '-u', 'origin', 'main']);
        await runGit(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);

        const wtBase = await mkdtemp(join(tmpdir(), 'w94g1-full-wt-'));
        cleanups.push(() => rm(wtBase, { recursive: true, force: true }));
        const wt = join(wtBase, 'feature');
        await runGit(repo, ['worktree', 'add', '-b', 'feature', wt]);
        await runGit(wt, ['push', '-u', 'origin', 'feature']);
        await writeFile(join(wt, 'unpushed.txt'), 'change\n');
        await runGit(wt, ['add', 'unpushed.txt']);
        await runGit(wt, ['commit', '-m', 'unpushed feature commit']);
        await runGit(repo, ['worktree', 'lock', '--reason', 'keep-locked', wt]);
        const wtHead = await runGit(wt, ['rev-parse', 'HEAD']);

        const real = createRealGitScmBackendRuntimeServices();
        let lsFilesUsedStreaming = false;
        let lsFilesStoppedEarly: boolean | undefined;

        const [entry] = await runWithRealGitScmRuntime(() =>
            runWithGitScmCommandRunner(async (input) => {
                if (input.args[0] === 'ls-files' && input.args.includes('--stage') && 'stdoutConsumer' in input) {
                    lsFilesUsedStreaming = true;
                    const result = await real.runCommandStreaming!(input);
                    lsFilesStoppedEarly = result.stoppedEarly;
                    return result;
                }
                return 'stdoutConsumer' in input
                    ? real.runCommandStreaming!(input)
                    : real.runCommand(input);
            }, () => readWorktreeStatusEnrichmentForPaths({ worktreePaths: [wt] })),
        );

        expect(lsFilesUsedStreaming).toBe(true);
        expect(lsFilesStoppedEarly).toBe(false);
        expect(entry).toMatchObject({
            path: wt,
            changeCount: 0,
            hasSubmodules: false,
            headOid: wtHead,
            isLocked: true,
            lockReason: 'keep-locked',
            upstream: 'origin/feature',
            upstreamGone: false,
            ahead: 1,
            mergedIntoDefault: false,
            mergedByPatchId: false,
            mergeStatus: 'unmerged',
        });
        expect(entry?.lastActivityAt).toBeGreaterThan(0);
    });
});

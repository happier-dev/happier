import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readWorktreeChangeFingerprint } from './readWorktreeChangeFingerprint';
import { runScmCommand, runWithScmCommandRunner, type ScmCommandInput, type ScmExecResult } from './runtime';
import { readScmWorkEvidence } from './actions/readScmWorkEvidence';
import { createDeferred } from '@/testkit/async/deferred';

function recordGitCommands(commands: ScmCommandInput[]) {
    return (input: ScmCommandInput): Promise<ScmExecResult> => new Promise((resolve) => {
        commands.push(input);
        const child = execFile(
            input.bin,
            input.args,
            { cwd: input.cwd, env: { ...process.env, ...input.env }, encoding: 'utf8', signal: input.signal },
            (error, stdout, stderr) => resolve({
                success: !error,
                stdout,
                stderr,
                exitCode: error ? (typeof error.code === 'number' ? error.code : -1) : 0,
            }),
        );
        child.stdin?.end(input.stdin);
    });
}

describe('W26-P CLI SCM & Git Daemon Loop Cost Contracts', () => {
    let root: string;
    let repo: string;

    async function git(args: string[], cwd = repo): Promise<void> {
        const result = await runScmCommand({ bin: 'git', cwd, args });
        if (!result.success) throw new Error(result.stderr);
    }

    beforeEach(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-w26p-scm-cost-'));
        repo = join(root, 'repo');
        await mkdir(repo);
        await git(['init']);
        await writeFile(join(repo, 'tracked.txt'), 'original\n');
        await git(['add', '--', 'tracked.txt']);
        await git([
            '-c', 'user.name=W26P Test',
            '-c', 'user.email=w26p@example.invalid',
            '-c', 'commit.gpgsign=false',
            'commit', '-m', 'Initial commit',
        ]);
    });

    afterEach(async () => {
        await rm(root, { recursive: true, force: true });
    });

    it('uses 1 git spawn on a clean repo and 2 git spawns (0 diff / 0 ls-files) on a dirty repo in readWorktreeChangeFingerprint', async () => {
        // 1. Clean repo:
        const cleanCommands: ScmCommandInput[] = [];
        const cleanResult = await runWithScmCommandRunner(
            recordGitCommands(cleanCommands),
            () => readWorktreeChangeFingerprint(repo),
        );
        expect(cleanResult.kind).toBe('available');
        // BEFORE: 4 git spawns (rev-parse + status + diff + ls-files).
        // AFTER: 1 git spawn (status --porcelain=v2 only!).
        expect(cleanCommands).toHaveLength(1);
        expect(cleanCommands[0]?.args[0]).toBe('status');

        // 2. Dirty repo (tracked edit + untracked file):
        await writeFile(join(repo, 'tracked.txt'), 'edited\n');
        await writeFile(join(repo, 'untracked.txt'), 'new\n');
        const dirtyCommands: ScmCommandInput[] = [];
        const dirtyResult = await runWithScmCommandRunner(
            recordGitCommands(dirtyCommands),
            () => readWorktreeChangeFingerprint(repo),
        );
        expect(dirtyResult.kind).toBe('available');
        expect(dirtyResult.kind === 'available' && cleanResult.kind === 'available' && dirtyResult.fingerprint !== cleanResult.fingerprint).toBe(true);
        // BEFORE: 4 git spawns including full-index `git diff` and full-tree `git ls-files`.
        // AFTER: at most 2 git spawns (status + rev-parse), 0 `diff` and 0 `ls-files`!
        expect(dirtyCommands.length).toBeLessThanOrEqual(2);
        expect(dirtyCommands.some((cmd) => cmd.args[0] === 'diff')).toBe(false);
        expect(dirtyCommands.some((cmd) => cmd.args[0] === 'ls-files')).toBe(false);
    });

    it('overlaps branchList and pullRequestListStates concurrently in readScmWorkEvidence', async () => {
        const branchDeferred = createDeferred<{ success: true; branches: [] }>();
        let prStartedBeforeBranchSettled = false;
        let branchSettled = false;

        const fakeBackend = {
            id: 'git-test',
            selection: { modeSelectionScores: { '.git': 100 }, preferencePriority: 100 },
            detectRepo: async () => ({ isRepo: true, rootPath: repo, mode: '.git' as const }),
            branchList: async () => {
                const res = await branchDeferred.promise;
                branchSettled = true;
                return res;
            },
            pullRequestListStates: async ({ request }: { request: { states: readonly string[] } }) => {
                prStartedBeforeBranchSettled = !branchSettled;
                branchDeferred.resolve({ success: true, branches: [] });
                return {
                    results: request.states.map(() => ({
                        ok: true as const,
                        response: { success: true as const, pullRequests: [] },
                    })),
                };
            },
        };
        const fakeRegistry = {
            selectBackend: async () => ({ backend: fakeBackend, detection: { isRepo: true, rootPath: repo, mode: '.git' as const } }),
            listBackends: () => [fakeBackend],
            getBackend: () => fakeBackend,
        } as any;

        const response = await readScmWorkEvidence({
            request: { sessions: [{ sessionId: 'sess-1', cwd: repo, turnIds: ['turn-1'] }] },
            authorizeSession: async () => true,
            refusalCode: () => undefined,
            workingDirectory: repo,
            registry: fakeRegistry,
        });

        expect(response.sessions).toHaveLength(1);
        // BEFORE: pullRequestListStates only started AFTER branchList resolved (serialized!).
        // AFTER: pullRequestListStates starts concurrently before branchList settles!
        expect(prStartedBeforeBranchSettled).toBe(true);
    });
});

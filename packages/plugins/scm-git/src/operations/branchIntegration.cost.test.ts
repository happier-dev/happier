import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runWithBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';

import { createRealGitScmBackendRuntimeServices, runWithGitScmCommandRunner, runWithRealGitScmRuntime } from '../testkit/scmRuntime.test-support.js';
import { observeGitBranchIntegrations, readGitCommitReach } from './branchIntegration.js';

const roots: string[] = [];
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function fixture() {
    const repo = await mkdtemp(join(tmpdir(), 'happier-branch-integration-'));
    roots.push(repo);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.name', 'Branch fixture');
    git(repo, 'config', 'user.email', 'branch@example.invalid');
    git(repo, 'config', 'core.autocrlf', 'false');
    const commit = async (files: Readonly<Record<string, string>>, message: string) => {
        for (const [path, content] of Object.entries(files)) await writeFile(join(repo, path), content);
        git(repo, 'add', '.');
        git(repo, 'commit', '--allow-empty', '-m', message);
    };
    const branch = (name: string, from = 'main') => git(repo, 'switch', '-c', name, from);
    const main = () => git(repo, 'switch', 'main');
    await commit({ shared: '1\n' }, 'base');
    return { repo, commit, branch, main };
}

async function observe(repo: string, branches: readonly string[]) {
    const real = createRealGitScmBackendRuntimeServices();
    const launches: string[][] = [];
    const heads = branches.map(name => git(repo, 'rev-parse', name));
    const observed = await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(input => {
        launches.push([...input.args]);
        return 'stdoutConsumer' in input ? real.runCommandStreaming!(input) : real.runCommand(input);
    }, () => observeGitBranchIntegrations({ cwd: repo, baseRef: 'main', heads })));
    return { launches, statuses: Object.fromEntries(branches.map((name, index) => [name, observed.get(heads[index]!)?.mergeStatus])) };
}

describe('merge facts for many branches', () => {
    it('tells landed branches from open ones however they landed', async () => {
        const f = await fixture();
        f.branch('ancestor');
        await f.commit({ ancestor: '1\n' }, 'ancestor');
        f.main();
        git(f.repo, 'merge', '--ff-only', 'ancestor');

        f.branch('squashed');
        await f.commit({ 'b first': '1\n' }, 'one');
        await f.commit({ 'a second': '1\n' }, 'two');
        f.main();
        f.branch('rebased');
        await f.commit({ rebased1: '1\n' }, 'one');
        await f.commit({ rebased2: '1\n' }, 'two');
        f.main();
        f.branch('updated');
        await f.commit({ updated: '1\n' }, 'one');
        f.main();
        await f.commit({ shared: '2\n' }, 'advance');
        git(f.repo, 'switch', 'updated');
        git(f.repo, 'merge', '--no-edit', 'main');
        f.main();
        f.branch('open');
        await f.commit({ open: '1\n' }, 'open');
        f.main();
        // Touches exactly the path that landed below, with different content.
        f.branch('lookalike');
        await f.commit({ rebased1: 'other\n' }, 'lookalike');
        f.main();
        f.branch('emptied');
        await f.commit({}, 'empty');
        f.main();
        git(f.repo, 'switch', '--orphan', 'unrelated');
        await f.commit({ unrelated: '1\n' }, 'unrelated');
        f.main();

        for (const name of ['squashed', 'updated']) {
            git(f.repo, 'merge', '--squash', name);
            git(f.repo, 'commit', '-m', `squash ${name}`);
        }
        git(f.repo, 'cherry-pick', 'main..rebased');
        // Reorders the paths `git log` prints, but not the ones `git diff-tree` prints.
        await writeFile(join(f.repo, '.git', 'path-order'), 'b first\na second\n');
        git(f.repo, 'config', 'diff.orderFile', '.git/path-order');

        const { statuses, launches } = await observe(f.repo, ['ancestor', 'squashed', 'rebased', 'updated', 'open', 'lookalike', 'emptied', 'unrelated', 'main']);
        expect(statuses).toEqual({
            ancestor: 'merged_ancestry', main: 'merged_ancestry',
            squashed: 'merged_patch_id', rebased: 'merged_patch_id', updated: 'merged_patch_id',
            open: 'unmerged', lookalike: 'unmerged', emptied: 'unmerged', unrelated: 'unmerged',
        });
        expect(launches.filter(args => args[0] === 'rev-list' && args.includes('--merges'))).toEqual([]);
        expect(launches.filter(args => args[0] === 'diff' && args.includes('--name-only'))).toEqual([]);
    }, 60_000);

    it('reads each shared base patch once across rebase proofs and squash fallback', async () => {
        const ancestor = '0'.repeat(40);
        const branchA = 'a'.repeat(40);
        const branchB = 'b'.repeat(40);
        const whitespaceBranch = 'c'.repeat(40);
        const baseA = 'd'.repeat(40);
        const baseB = 'e'.repeat(40);
        const patchA = '1'.repeat(40);
        const patchB = '2'.repeat(40);
        const whitespacePatch = '3'.repeat(40);
        const patchIds = new Map([
            [branchA, patchA], [branchB, patchB], [whitespaceBranch, whitespacePatch],
            [baseA, patchA], [baseB, patchB],
        ]);
        const nameLog = (commits: readonly string[]) => commits.map(commit => `\0${commit}\0\nshared\0`).join('');
        const result = (stdout: string) => ({ success: true, stdout, stderr: '', exitCode: 0 });

        async function compare(heads: readonly string[], options: { failBranch?: string; distinctMergeBases?: true } = {}) {
            const boundary = (head: string) => options.distinctMergeBases && head === branchB ? baseA : ancestor;
            async function runCommand({ args, stdin }: { args: readonly string[]; stdin?: string }) {
                if (args[0] === 'rev-list') {
                    return result((stdin ?? '').trim().split('\n').filter(head => head !== ancestor)
                        .map(head => `${head} ${boundary(head)}\n`).join(''));
                }
                if (args[0] === 'merge-base' && args[1] === '--octopus') return result(`${ancestor}\n`);
                if (args[0] === 'diff-tree') {
                    return result((stdin ?? '').trim().split('\n').map(line =>
                        `${line.split(' ')[0]}\0:100644 100644 a b M\0shared\0`).join(''));
                }
                if (args[0] === 'log' && args.includes('--name-only')) {
                    const branch = [branchA, branchB, whitespaceBranch].find(head => args.includes(`${boundary(head)}..${head}`));
                    if (branch) return result(nameLog([branch]));
                    return result(nameLog(args.includes(`${baseA}..main`) ? [baseB] : [baseA, baseB]));
                }
                // Git cherry treats the whitespace mismatch as an equivalence candidate, too.
                if (args[0] === 'cherry') return result(`- ${args[2]}\n`);
                throw new Error(`Unexpected Git command: ${args.join(' ')}`);
            }

            const patchInputs: string[][] = [];
            const aggregateReads: string[] = [];
            const integration = await runWithBackendRuntimeServices({
                readEnvironment: () => ({}),
                runCommand,
                async runCommandStreaming(input) {
                    const response = await runCommand(input);
                    input.stdoutConsumer(Buffer.from(response.stdout));
                    return result('');
                },
                async runGitPatchId({ args, stdin }) {
                    if (args[0] === 'diff') {
                        aggregateReads.push(args[args.length - 1]!);
                        return result(`${whitespacePatch} ${ancestor}\n`);
                    }
                    const commits = (stdin ?? '').trim().split('\n');
                    patchInputs.push(commits);
                    if (options.failBranch && commits.includes(options.failBranch)) return { ...result(''), success: false, exitCode: 1 };
                    return result(commits.map(commit => `${patchIds.get(commit)} ${commit}\n`).join(''));
                },
            }, () => observeGitBranchIntegrations({ cwd: '/repo', baseRef: 'main', heads }));
            return { integration, patchInputs, aggregateReads };
        }

        const ancestry = await compare([ancestor]);
        expect(ancestry.integration.get(ancestor)).toEqual({ mergeStatus: 'merged_ancestry' });
        expect(ancestry.patchInputs).toEqual([]);
        expect(ancestry.aggregateReads).toEqual([]);

        const single = await compare([branchA]);
        expect(single.integration.get(branchA)).toEqual({ mergeStatus: 'merged_patch_id' });
        expect(single.patchInputs.map(input => [...input].sort())).toEqual([[branchA, baseA, baseB]]);
        expect(single.aggregateReads).toEqual([]);

        const batch = await compare([branchA, branchB, whitespaceBranch, branchA, ancestor]);
        expect(batch.integration).toEqual(new Map([
            [branchA, { mergeStatus: 'merged_patch_id' }],
            [branchB, { mergeStatus: 'merged_patch_id' }],
            [whitespaceBranch, { mergeStatus: 'unmerged' }],
            [ancestor, { mergeStatus: 'merged_ancestry' }],
        ]));
        expect(batch.aggregateReads).toEqual([`${ancestor}..${whitespaceBranch}`]);
        const orderedInputs = batch.patchInputs.flat().sort();
        expect(orderedInputs).toEqual([branchA, branchB, whitespaceBranch, baseA, baseB]);

        // Branch B forked later so its base candidates only include baseB.
        const overlapping = await compare([branchB, branchA], { distinctMergeBases: true });
        expect(overlapping.integration.get(branchA)).toEqual({ mergeStatus: 'merged_patch_id' });
        expect(overlapping.integration.get(branchB)).toEqual({ mergeStatus: 'merged_patch_id' });
        expect(overlapping.patchInputs.flat().sort()).toEqual([branchA, branchB, baseA, baseB]);

        const failed = await compare([branchA, branchB], { failBranch: branchA });
        expect(failed.integration.get(branchA)).toEqual({ mergeStatus: 'unmerged', incomplete: true });
        expect(failed.integration.get(branchB)).toEqual({ mergeStatus: 'merged_patch_id' });
    });

    it('starts no Git process for another branch that has not landed', async () => {
        const f = await fixture();
        const branches: string[] = [];
        for (let index = 0; index < 12; index++) {
            f.branch(`open-${index}`);
            await f.commit({ [`open-${index}`]: '1\n' }, `open ${index}`);
            f.main();
            branches.push(`open-${index}`);
        }
        await f.commit({ shared: '2\n' }, 'advance');

        const few = await observe(f.repo, branches.slice(0, 2));
        const many = await observe(f.repo, branches);
        expect(new Set(Object.values(many.statuses))).toEqual(new Set(['unmerged']));
        expect(many.launches).toHaveLength(few.launches.length);

        // One that landed is compared; its neighbours still cost nothing.
        git(f.repo, 'cherry-pick', 'open-3');
        const landed = await observe(f.repo, branches);
        expect(landed.statuses['open-3']).toBe('merged_patch_id');
        expect(landed.launches.filter(args => args[0] === 'cherry')).toHaveLength(1);
    }, 60_000);

    it('counts each head against the excluded refs as Git does', async () => {
        const f = await fixture();
        git(f.repo, 'update-ref', 'refs/remotes/origin/main', 'main');
        f.branch('one');
        await f.commit({ one: '1\n' }, 'one');
        f.branch('stacked', 'one');
        await f.commit({ stacked: '1\n' }, 'stacked');
        f.main();
        await f.commit({ shared: '2\n' }, 'local only');
        git(f.repo, 'switch', 'stacked');
        git(f.repo, 'merge', '--no-edit', 'main');
        const names = ['one', 'stacked', 'main', 'origin/main'];
        const heads = names.map(name => git(f.repo, 'rev-parse', name));

        const reach = await runWithRealGitScmRuntime(() => readGitCommitReach({ cwd: f.repo, heads, notReachableFrom: ['--remotes'] }));
        expect(heads.map(head => reach?.get(head)?.commits)).toEqual(
            heads.map(head => Number(git(f.repo, 'rev-list', '--count', head, '--not', '--remotes'))));
        expect(reach?.get(heads[0]!)).toEqual({ commits: 1, boundary: [git(f.repo, 'merge-base', 'origin/main', 'one')], hasMergeCommit: false });
        expect(reach?.get(heads[1]!)?.hasMergeCommit).toBe(true);
    }, 60_000);
});

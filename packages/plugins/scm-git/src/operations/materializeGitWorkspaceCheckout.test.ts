import { execFile as execFileCallback } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/plugin-sdk/scm';
import { buildWorktreeRelativePath, normalizeWorktreeDisplayName } from '@happier-dev/plugin-sdk/scm';
import { runWithBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import { runWithHostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting/runtime';

import { createGithubRepositoryProvisioningAdapter } from '../../../scm-github/src/repositoryProvisioning/createRepositoryWithAuthFallback.js';
import { createGitBackend } from '../backend.js';
import { inspectGitCheckoutIdentity } from '../checkoutIdentity.js';
import {
    createRealGitScmBackendRuntimeServices,
    createScmHostingProviderRuntimeServicesForTest,
    runWithGitScmCommandRunner,
    runWithRealGitScmRuntime,
} from '../testkit/scmRuntime.test-support.js';
import {
    createGitWorkspaceCheckoutAtDefaultPath,
    materializeGitWorkspaceCheckoutAtPath,
    prepareGitReviewWorkspace,
} from './materializeGitWorkspaceCheckout.js';
import { makeCloneTargetDescription, makeProviderRegistry } from './repositoryCloneOperations.test-support.js';

const execFile = promisify(execFileCallback);

async function makeTempDir(prefix: string): Promise<string> {
    return await mkdtemp(join(tmpdir(), prefix));
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
    const { stdout } = await execFile('git', [...args], { cwd });
    return stdout.trim();
}

async function configureGitRepo(cwd: string): Promise<void> {
    await runGit(cwd, ['config', 'user.email', 'test@example.com']);
    await runGit(cwd, ['config', 'user.name', 'Happier Test']);
}

async function writeTrackedFile(cwd: string, relativePath: string, contents: string): Promise<void> {
    await writeFile(join(cwd, relativePath), contents, 'utf8');
    await runGit(cwd, ['add', relativePath]);
}

/** Holds the first start while .env.local is still missing from a worktree that Git already lists. */
async function startPausedInCopy(start: (from: string, checkout: { displayName: string; branchMode: 'new' | 'existing'; targetPath?: string; namedStartKey?: string }) =>
    Promise<{ targetPath: string; created: boolean }>, repo: string, checkout: Parameters<typeof start>[1], failure?: 'copy' | 'add') {
    const services = createRealGitScmBackendRuntimeServices();
    const files = services.repositoryFileSystem!;
    const path = checkout.targetPath ?? join(repo, '.dev', 'worktree', checkout.displayName);
    let paused!: () => void; let resume!: () => void;
    const reached = new Promise<void>(resolve => { paused = resolve; });
    const released = new Promise<void>(resolve => { resume = resolve; });
    const started = runWithBackendRuntimeServices({ ...services, repositoryFileSystem: { ...files, async mkdir(target, options) {
        if (target === path) {
            paused(); await released;
            if (failure === 'copy') throw new Error('disk full');
        }
        return files.mkdir(target, options);
    } }, async runCommand(input) {
        const result = await services.runCommand(input);
        if (failure !== 'add' || input.args[0] !== 'worktree' || input.args[1] !== 'add') return result;
        paused(); await released;
        await runGit(repo, ['worktree', 'remove', '--force', path]);
        return { success: false, stdout: '', stderr: 'fatal: could not write the worktree', exitCode: 128 };
    } }, () => start(repo, checkout));
    await Promise.race([reached, started]);
    expect(await runGit(repo, ['worktree', 'list', '--porcelain'])).toContain(path);
    await expect(access(join(path, '.env.local'))).rejects.toMatchObject({ code: 'ENOENT' });
    return { started, resume, path };
}

async function makeRepoWithIncludedFile(): Promise<string> {
    const repo = await realpath(await makeTempDir('git-reuse-include-'));
    await runGit(repo, ['init', '-b', 'main']);
    await configureGitRepo(repo);
    await writeTrackedFile(repo, '.gitignore', '.env.local\n.dev/\n');
    await runGit(repo, ['commit', '-m', 'base']);
    await runGit(repo, ['branch', 'feature']);
    await writeFile(join(repo, '.env.local'), 'MODE=local\n');
    await writeFile(join(repo, '.worktreeinclude'), '.env.local\n');
    return repo;
}

const startContext = (from: string) => ({ cwd: from, projectKey: from, detection: { isRepo: true, rootPath: from, mode: '.git' as const } });
const startCheckout: Parameters<typeof startPausedInCopy>[0] = (from, { targetPath, ...checkout }) =>
    createGitBackend().workspaceIntegration!.realizeWorkspaceCheckout!({ context: startContext(from),
        workspaceCheckoutRealization: { kind: 'git_worktree', sourcePath: from, baseRef: null, ...checkout, ...(targetPath ? { targetPath } : {}) } });
const settledWithin = (work: Promise<unknown>, ms: number) =>
    Promise.race([work.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms))]);

describe('materializeGitWorkspaceCheckout', { timeout: 20_000 }, () => {
    it('prepares a GitLab fork branch without repurposing the checkout’s main', async () => {
        const root = await makeTempDir('git-review-fork-main-');
        try {
            await runGit(root, ['init', '-b', 'main', 'base']);
            const base = join(root, 'base');
            const checkout = join(root, 'checkout');
            const fork = join(root, 'fork');
            await configureGitRepo(base);
            await runGit(base, ['commit', '--allow-empty', '-m', 'base']);
            await runGit(root, ['clone', base, checkout]);
            await runGit(root, ['clone', '--bare', base, fork]);
            const personal = await runGit(checkout, ['rev-parse', 'main']);
            const baseUrl = 'https://gitlab.example/target/project.git';
            await runGit(checkout, ['remote', 'rename', 'origin', 'upstream']);
            await runGit(checkout, ['remote', 'set-url', 'upstream', baseUrl]);
            await runGit(checkout, ['config', `url.${base}.insteadOf`, baseUrl]);
            await runGit(checkout, ['branch', '--unset-upstream', 'main']);
            await runGit(checkout, ['switch', '-c', 'personal']);
            const personalFolder = join(root, 'personal');
            await runGit(checkout, ['worktree', 'add', personalFolder, 'main']);
            await runGit(base, ['commit', '--allow-empty', '-m', 'fork work']);
            await runGit(base, ['push', fork, 'HEAD:refs/heads/main']);
            const sourceHeadSha = await runGit(base, ['rev-parse', 'HEAD']);
            const cloneUrl = 'https://gitlab.example/people/team/project.git';
            await runGit(checkout, ['config', `url.${fork}.insteadOf`, cloneUrl]);
            await runGit(checkout, ['remote', 'add', 'fork', cloneUrl]);
            const reopen = () => runWithRealGitScmRuntime(() => prepareGitReviewWorkspace({
                repoRoot: checkout,
                targetRepository: { kind: 'gitlab', deployment: 'https://gitlab.example', repository: 'target/project' },
                sourceTip: {
                    repository: { kind: 'gitlab', deployment: 'https://gitlab.example', repository: 'people/team/project' },
                    cloneUrl, branch: 'main', sourceHeadSha, fetchRef: 'refs/heads/main',
                },
            }));
            const prepared = await reopen();
            expect(prepared.branchName).toBe('people/team/main');
            expect((await reopen()).targetPath).toBe(prepared.targetPath);
            expect(await runGit(personalFolder, ['rev-parse', 'HEAD'])).toBe(personal);
            expect(await runGit(prepared.targetPath, ['rev-parse', 'HEAD'])).toBe(sourceHeadSha);
            expect(await runGit(prepared.targetPath, ['rev-parse', '--symbolic-full-name', '@{upstream}'])).toBe('refs/remotes/fork/main');
        } finally {
            await rm(root, { force: true, recursive: true });
        }
    });

    it('prepares the private source through the selected connected account without a Machine Git login', async () => {
        const root = await makeTempDir('git-review-connected-fetch-');
        const repoRoot = join(root, 'checkout');
        const remote = join(root, 'private.git');
        const cloneUrl = 'https://github.com/happier-dev/happier.git';
        const token = 'selected-fixture-token';
        const sourceRef = 'refs/pull/7/head';
        try {
            await mkdir(repoRoot);
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['commit', '--allow-empty', '-m', 'base']);
            const base = await runGit(repoRoot, ['rev-parse', 'HEAD']);
            const tree = await runGit(repoRoot, ['rev-parse', 'HEAD^{tree}']);
            const head = await runGit(repoRoot, ['commit-tree', tree, '-p', base, '-m', 'review subject']);
            await runGit(repoRoot, ['init', '--bare', remote]);
            await runGit(repoRoot, ['push', remote, `${head}:${sourceRef}`]);
            await runGit(repoRoot, ['remote', 'add', 'origin', cloneUrl]);

            const runtime = createRealGitScmBackendRuntimeServices();
            const hosting = {
                ...createScmHostingProviderRuntimeServicesForTest(makeProviderRegistry(
                    makeCloneTargetDescription(remote), createGithubRepositoryProvisioningAdapter(),
                )),
                async resolveScmHostingTokenMaterialization() {
                    return { kind: 'available' as const, token };
                },
            };
            const sourceTip = { repository: { kind: 'github' as const, deployment: 'https://github.com', repository: 'happier-dev/happier' },
                cloneUrl, branch: 'review-subject', sourceHeadSha: head, fetchRef: sourceRef };
            const preparation = runWithHostingProviderRuntimeServices(hosting, () => runWithBackendRuntimeServices({
                ...runtime,
                runCommand: command => command.args[0] === 'fetch'
                    ? Promise.resolve({ success: false, exitCode: 128, stdout: '', stderr: "could not read Username for 'https://github.com': terminal prompts disabled" })
                    : runtime.runCommand(command),
                repositoryTransport: {
                    requiresConnectedAccount: false,
                    async run({ repositories, command }) {
                        // The private network accepts only this repository and the selected user's credential.
                        expect(repositories).toEqual([{ url: cloneUrl, authorizationHeader: `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` }]);
                        expect(JSON.stringify(command)).not.toContain(token);
                        return await runtime.runCommand({ ...command, args: ['-c', `url.${pathToFileURL(remote).href}.insteadOf=${cloneUrl}`, ...command.args] });
                    },
                },
            }, () => prepareGitReviewWorkspace({ repoRoot, sourceTip, useConnectedAccount: true })));
            await expect(preparation).resolves.toMatchObject({ branchName: 'review-subject', created: true });
            const prepared = await preparation;
            await expect(runGit(prepared.targetPath, ['rev-parse', 'HEAD'])).resolves.toBe(head);
            await expect(runGit(repoRoot, ['rev-parse', 'HEAD'])).resolves.toBe(base);
            await expect(runGit(repoRoot, ['remote', 'get-url', 'origin'])).resolves.toBe(cloneUrl);
        } finally { await rm(root, { recursive: true, force: true }); }
    });

    it('admits only the first fetch URL when another configured URL names the approved base repository', async () => {
        const root = await makeTempDir('git-source-fetch-multiple-urls-');
        const repoRoot = join(root, 'source');
        const base = join(root, 'base.git');
        const fork = join(root, 'fork.git');
        try {
            await mkdir(repoRoot);
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await writeTrackedFile(repoRoot, 'compose.yaml', 'approved H');
            await runGit(repoRoot, ['commit', '-m', 'H']);
            const approved = await runGit(repoRoot, ['rev-parse', 'HEAD']);
            await writeTrackedFile(repoRoot, 'compose.yaml', 'base B');
            await runGit(repoRoot, ['commit', '-m', 'B']);
            const advancedBase = await runGit(repoRoot, ['rev-parse', 'HEAD']);
            await runGit(repoRoot, ['init', '--bare', base]);
            await runGit(repoRoot, ['init', '--bare', fork]);
            await runGit(repoRoot, ['push', base, `${advancedBase}:refs/pull/7/head`]);
            await runGit(repoRoot, ['push', fork, `${approved}:refs/pull/7/head`]);
            const baseUrl = 'https://github.example.test/base/project.git';
            const forkUrl = 'https://github.example.test/fork/project.git';
            await runGit(repoRoot, ['config', `url.${pathToFileURL(base).href}.insteadOf`, baseUrl]);
            await runGit(repoRoot, ['config', `url.${pathToFileURL(fork).href}.insteadOf`, forkUrl]);
            await runGit(repoRoot, ['remote', 'add', 'origin', forkUrl]);
            await runGit(repoRoot, ['remote', 'set-url', '--add', 'origin', baseUrl]);
            await expect(runWithRealGitScmRuntime(() => prepareGitReviewWorkspace({ repoRoot,
                sourceTip: { repository: { kind: 'github', deployment: 'https://github.example.test', repository: 'base/project' },
                    cloneUrl: baseUrl, branch: 'approved-preview', sourceHeadSha: approved, fetchRef: 'refs/pull/7/head' },
            }))).rejects.toMatchObject({ errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_NOT_FOUND });
            await runGit(repoRoot, ['config', '--unset-all', 'remote.origin.url']);
            await runGit(repoRoot, ['config', '--add', 'remote.origin.url', baseUrl]);
            const runtime = createRealGitScmBackendRuntimeServices();
            let interleaved = false;
            await expect(runWithGitScmCommandRunner(async input => {
                const result = await runtime.runCommand(input);
                if (input.args[0] === 'fetch' && !interleaved) {
                    interleaved = true;
                    // A separate real fetch overwrites shared FETCH_HEAD with H
                    // while this invocation must still refuse the base's B.
                    await runGit(repoRoot, ['fetch', fork, 'refs/pull/7/head']);
                }
                return result;
            }, () => prepareGitReviewWorkspace({ repoRoot,
                sourceTip: { repository: { kind: 'github', deployment: 'https://github.example.test', repository: 'base/project' },
                    cloneUrl: baseUrl, branch: 'approved-preview', sourceHeadSha: approved, fetchRef: 'refs/pull/7/head' },
            }))).rejects.toMatchObject({ code: 'approval_stale' });
            expect(interleaved).toBe(true);
            expect(await runGit(repoRoot, ['rev-parse', 'HEAD'])).toBe(advancedBase);
            expect(await runGit(repoRoot, ['for-each-ref', '--format=%(refname)', 'refs/happier/source-fetch'])).toBe('');
        } finally { await rm(root, { recursive: true, force: true }); }
    });
    it.each(['refs/remotes/origin', 'refs/company'])('materializes an existing branch fetched only into %s', async (destination) => {
        const root = await makeTempDir('git-materialize-remote-tracking-');
        const repoRoot = join(root, 'source');
        const targetPath = join(root, 'worktrees', 'feature');
        try {
            await mkdir(repoRoot);
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['commit', '--allow-empty', '-m', 'initial']);
            await runGit(repoRoot, ['remote', 'add', 'origin', repoRoot]);
            await runGit(repoRoot, ['config', 'remote.origin.fetch', `+refs/heads/*:${destination}/*`]);
            await runGit(repoRoot, ['update-ref', 'refs/heads/feature', 'HEAD']);
            await runGit(repoRoot, ['fetch', 'origin']);
            await runGit(repoRoot, ['update-ref', '-d', 'refs/heads/feature']);
            await expect(runGit(repoRoot, ['show-ref', '--verify', 'refs/heads/feature'])).rejects.toThrow();

            const runtime = createRealGitScmBackendRuntimeServices();
            let fetchConfigReads = 0;
            const result = await runWithGitScmCommandRunner(async (input) => {
                if (input.args[0] === 'config') fetchConfigReads += 1;
                return await runtime.runCommand(input);
            }, () => materializeGitWorkspaceCheckoutAtPath({
                repoRoot, targetPath, displayName: 'feature', baseRef: null, branchMode: 'existing',
            }));

            expect(result).toMatchObject({ branchName: 'feature', reused: false });
            expect(await realpath(result.targetPath)).toBe(await realpath(targetPath));
            await expect(runGit(targetPath, ['branch', '--show-current'])).resolves.toBe('feature');
            await expect(runGit(targetPath, ['rev-parse', '--symbolic-full-name', '@{upstream}'])).resolves.toBe(`${destination}/feature`);
            await expect(runGit(targetPath, ['rev-parse', 'HEAD'])).resolves.toBe(await runGit(repoRoot, ['rev-parse', `${destination}/feature`]));
            await expect(runGit(repoRoot, ['branch', '--show-current'])).resolves.toBe('main');
            // Extra config discovery belongs only to the nonstandard-namespace miss.
            expect(fetchConfigReads).toBe(destination === 'refs/company' ? 1 : 0);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('fetches a commit named by its full hash when this checkout has never seen it', async () => {
        const root = await makeTempDir('git-materialize-missing-commit-');
        const repoRoot = join(root, 'source');
        const remote = join(root, 'remote.git');
        const targetPath = join(root, 'worktrees', 'merged');
        try {
            await mkdir(repoRoot);
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['commit', '--allow-empty', '-m', 'initial']);
            await runGit(root, ['clone', '--bare', repoRoot, remote]);
            await runGit(repoRoot, ['remote', 'add', 'origin', pathToFileURL(remote).href]);
            const known = await runGit(repoRoot, ['rev-parse', 'HEAD']);
            const tree = await runGit(repoRoot, ['rev-parse', 'HEAD^{tree}']);
            await configureGitRepo(remote);
            const merged = await runGit(remote, ['commit-tree', tree, '-p', known, '-m', 'merged elsewhere']);
            await runGit(remote, ['update-ref', 'refs/heads/main', merged]);
            const refsBefore = await runGit(repoRoot, ['for-each-ref']);

            await expect(runWithRealGitScmRuntime(() => materializeGitWorkspaceCheckoutAtPath({
                repoRoot, targetPath: join(root, 'worktrees', 'nowhere'), displayName: 'nowhere', baseRef: 'e'.repeat(40), branchMode: 'new',
            }))).rejects.toMatchObject({ code: 'ref_unavailable' });
            expect(await runGit(repoRoot, ['for-each-ref'])).toBe(refsBefore);
            await runWithRealGitScmRuntime(() => materializeGitWorkspaceCheckoutAtPath({
                repoRoot, targetPath, displayName: 'merged', baseRef: merged, branchMode: 'new',
            }));
            await expect(runGit(targetPath, ['rev-parse', 'HEAD'])).resolves.toBe(merged);
            await expect(runGit(repoRoot, ['rev-parse', 'HEAD'])).resolves.toBe(known);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('refuses a tag shadowing a remote-only branch before effects but admits the exact local branch', async () => {
        const root = await makeTempDir('git-materialize-tag-shadow-');
        const repoRoot = join(root, 'source');
        const targetPath = join(root, 'worktrees', 'feature');
        const populatedTarget = join(root, 'populated');
        try {
            await mkdir(repoRoot);
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['commit', '--allow-empty', '-m', 'tag tip']);
            await runGit(repoRoot, ['tag', 'feature']);
            await runGit(repoRoot, ['commit', '--allow-empty', '-m', 'remote tip']);
            const remoteHead = await runGit(repoRoot, ['rev-parse', 'HEAD']);
            await runGit(repoRoot, ['remote', 'add', 'origin', repoRoot]);
            await runGit(repoRoot, ['update-ref', 'refs/remotes/origin/feature', remoteHead]);
            const worktreesBefore = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);
            await mkdir(populatedTarget);
            await writeFile(join(populatedTarget, 'keep.txt'), 'preserved\n');

            for (const path of [targetPath, populatedTarget]) {
                await expect(runWithRealGitScmRuntime(() => materializeGitWorkspaceCheckoutAtPath({
                    repoRoot, targetPath: path, displayName: 'feature', baseRef: null, branchMode: 'existing',
                }))).rejects.toMatchObject({ code: 'ref_unavailable' });
            }
            await expect(access(join(root, 'worktrees'))).rejects.toMatchObject({ code: 'ENOENT' });
            await expect(access(`${populatedTarget}.happier-materialize-tmp`)).rejects.toMatchObject({ code: 'ENOENT' });
            await expect(readFile(join(populatedTarget, 'keep.txt'), 'utf8')).resolves.toBe('preserved\n');
            await expect(runGit(repoRoot, ['worktree', 'list', '--porcelain'])).resolves.toBe(worktreesBefore);
            await expect(runGit(repoRoot, ['show-ref', '--verify', 'refs/heads/feature'])).rejects.toThrow();

            // An exact local branch takes precedence over its same-named tag in Git.
            await runGit(repoRoot, ['update-ref', 'refs/heads/feature', remoteHead]);
            const result = await runWithRealGitScmRuntime(() => materializeGitWorkspaceCheckoutAtPath({
                repoRoot, targetPath, displayName: 'feature', baseRef: null, branchMode: 'existing',
            }));
            expect(result).toMatchObject({ branchName: 'feature', reused: false });
            await expect(runGit(targetPath, ['branch', '--show-current'])).resolves.toBe('feature');
            await expect(runGit(targetPath, ['rev-parse', 'HEAD'])).resolves.toBe(remoteHead);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('refuses missing branches even with a configured remote before creating the target parent', async () => {
        const root = await makeTempDir('git-materialize-unavailable-remote-');
        const repoRoot = join(root, 'source');
        try {
            await mkdir(repoRoot);
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['commit', '--allow-empty', '-m', 'initial']);
            await runGit(repoRoot, ['remote', 'add', 'origin', repoRoot]);
            for (const displayName of ['feature', 'unconfigured/absent']) {
                const targetPath = join(root, displayName, 'checkout');
                await expect(runWithRealGitScmRuntime(() => materializeGitWorkspaceCheckoutAtPath({
                    repoRoot, targetPath, displayName, baseRef: null, branchMode: 'existing',
                }))).rejects.toMatchObject({ code: 'ref_unavailable' });
                await expect(access(join(root, displayName))).rejects.toMatchObject({ code: 'ENOENT' });
            }
            expect((await runGit(repoRoot, ['worktree', 'list', '--porcelain'])).match(/^worktree /gm)).toHaveLength(1);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('leaves ambiguous remote branches to native worktree add', async () => {
        const root = await makeTempDir('git-materialize-ambiguous-remote-');
        const repoRoot = join(root, 'source');
        const targetPath = join(root, 'worktrees', 'feature');
        try {
            await mkdir(repoRoot);
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['commit', '--allow-empty', '-m', 'initial']);
            for (const remote of ['origin', 'upstream']) {
                await runGit(repoRoot, ['remote', 'add', remote, repoRoot]);
                await runGit(repoRoot, ['update-ref', `refs/remotes/${remote}/feature`, 'HEAD']);
            }

            await expect(runWithRealGitScmRuntime(() => materializeGitWorkspaceCheckoutAtPath({
                repoRoot, targetPath, displayName: 'feature', baseRef: null, branchMode: 'existing',
            }))).rejects.not.toMatchObject({ code: 'ref_unavailable' });
            await expect(access(join(root, 'worktrees'))).resolves.toBeUndefined();
            await expect(access(targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('classifies a selected root without the provider-authorized source remote as a remote mismatch', async () => {
        const selectedRoot = await makeTempDir('git-review-workspace-remote-mismatch-');

        try {
            await runGit(selectedRoot, ['init']);
            await configureGitRepo(selectedRoot);
            await runGit(selectedRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(selectedRoot, 'README.md', 'main\n');
            await runGit(selectedRoot, ['commit', '-m', 'initial']);
            await runGit(selectedRoot, ['remote', 'add', 'origin', 'https://forge.example/target/repository.git']);

            await expect(runWithRealGitScmRuntime(() => prepareGitReviewWorkspace({
                repoRoot: selectedRoot,
                sourceTip: {
                    repository: {
                        kind: 'github',
                        deployment: 'https://forge.example',
                        repository: 'contributor/repository',
                    },
                    cloneUrl: 'https://forge.example/contributor/repository.git',
                    branch: 'feature/auth',
                    sourceHeadSha: '0123456789abcdef0123456789abcdef01234567',
                    fetchRef: 'refs/heads/feature/auth',
                },
            }))).rejects.toMatchObject({ errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_NOT_FOUND });
        } finally {
            await rm(selectedRoot, { recursive: true, force: true });
        }
    });

    it('never matches a configured remote whose deployment port differs from the authorized clone URL', async () => {
        const selectedRoot = await makeTempDir('git-review-workspace-port-mismatch-');

        try {
            await runGit(selectedRoot, ['init']);
            await configureGitRepo(selectedRoot);
            await runGit(selectedRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(selectedRoot, 'README.md', 'main\n');
            await runGit(selectedRoot, ['commit', '-m', 'initial']);
            await runGit(selectedRoot, [
                'remote', 'add', 'origin', 'https://gitlab.example.test:8443/team/repository.git',
            ]);

            await expect(runWithRealGitScmRuntime(() => prepareGitReviewWorkspace({
                repoRoot: selectedRoot,
                sourceTip: {
                    repository: {
                        kind: 'gitlab',
                        deployment: 'https://gitlab.example.test:9443',
                        repository: 'team/repository',
                    },
                    // Same host and same path — only the deployment port differs, and two ports
                    // on one host are two deployments.
                    cloneUrl: 'https://gitlab.example.test:9443/team/repository.git',
                    branch: 'feature/auth',
                    sourceHeadSha: '0123456789abcdef0123456789abcdef01234567',
                    fetchRef: 'refs/heads/feature/auth',
                },
            }))).rejects.toMatchObject({ errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_NOT_FOUND });
        } finally {
            await rm(selectedRoot, { recursive: true, force: true });
        }
    });

    it('materializes from a self-managed remote whose custom port matches the authorized clone URL', async () => {
        const remoteRoot = await makeTempDir('git-review-workspace-ported-remote-');
        const authorRoot = await makeTempDir('git-review-workspace-ported-author-');
        const selectedRoot = await makeTempDir('git-review-workspace-ported-selected-');
        const sourceUrl = 'https://gitlab.example.test:8443/gitlab/team/repository.git';

        try {
            await runGit(remoteRoot, ['init', '--bare']);
            await runGit(authorRoot, ['init']);
            await configureGitRepo(authorRoot);
            await runGit(authorRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(authorRoot, 'README.md', 'main\n');
            await runGit(authorRoot, ['commit', '-m', 'initial']);
            await runGit(authorRoot, ['remote', 'add', 'origin', remoteRoot]);
            await runGit(authorRoot, ['push', 'origin', 'main']);
            await runGit(authorRoot, ['switch', '-c', 'feature/auth']);
            await writeTrackedFile(authorRoot, 'feature.txt', 'feature\n');
            await runGit(authorRoot, ['commit', '-m', 'feature']);
            const sourceHeadSha = await runGit(authorRoot, ['rev-parse', 'HEAD']);
            await runGit(authorRoot, ['push', 'origin', 'feature/auth']);

            await runGit(selectedRoot, ['init']);
            await configureGitRepo(selectedRoot);
            await runGit(selectedRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(selectedRoot, 'README.md', 'main\n');
            await runGit(selectedRoot, ['commit', '-m', 'selected-initial']);
            await runGit(selectedRoot, ['remote', 'add', 'origin', sourceUrl]);
            await runGit(selectedRoot, ['config', `url.file://${remoteRoot}.insteadOf`, sourceUrl]);

            const prepared = await runWithRealGitScmRuntime(() => prepareGitReviewWorkspace({
                repoRoot: selectedRoot,
                sourceTip: {
                    repository: {
                        kind: 'gitlab',
                        deployment: 'https://gitlab.example.test:8443/gitlab',
                        repository: 'team/repository',
                    },
                    cloneUrl: sourceUrl,
                    branch: 'feature/auth',
                    sourceHeadSha,
                    fetchRef: 'refs/heads/feature/auth',
                },
            }));

            expect(prepared).toMatchObject({
                branchName: 'feature/auth',
                created: true,
                currentness: { kind: 'currentAtObservedHead' },
            });
            await expect(runGit(prepared.targetPath, ['rev-parse', 'HEAD'])).resolves.toBe(sourceHeadSha);
        } finally {
            await rm(remoteRoot, { recursive: true, force: true });
            await rm(authorRoot, { recursive: true, force: true });
            await rm(selectedRoot, { recursive: true, force: true });
        }
    });

    // A person usually has their own pull request's branch checked out: in the project folder itself, or in a
    // folder Happier may not use. Git lets one folder hold a branch, so the review gets a branch of its own.
    it.each(['the project folder', 'a folder outside the project'])('reviews a branch that is checked out in %s and leaves that folder alone', async (holder) => {
        const root = await makeTempDir('git-review-workspace-held-');
        const remote = join(root, 'remote.git');
        const repoRoot = join(root, 'source');
        const outside = join(root, 'elsewhere');
        const sourceUrl = 'https://forge.example/contributor/repository.git';
        try {
            await mkdir(repoRoot);
            await runGit(root, ['init', '--bare', remote]);
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await writeTrackedFile(repoRoot, 'README.md', 'main\n');
            await runGit(repoRoot, ['commit', '-m', 'initial']);
            await runGit(repoRoot, ['switch', '-c', 'feature/auth']);
            await writeTrackedFile(repoRoot, 'feature.txt', 'feature\n');
            await runGit(repoRoot, ['commit', '-m', 'feature']);
            await runGit(repoRoot, ['config', `url.${pathToFileURL(remote).href}.insteadOf`, sourceUrl]);
            await runGit(repoRoot, ['remote', 'add', 'origin', sourceUrl]);
            await runGit(repoRoot, ['push', 'origin', 'feature/auth']);
            const held = holder === 'the project folder' ? repoRoot : outside;
            if (held === outside) {
                await runGit(repoRoot, ['switch', 'main']);
                await runGit(repoRoot, ['worktree', 'add', outside, 'feature/auth']);
            }
            await writeFile(join(held, 'feature.txt'), 'my own unfinished work\n');
            const prepare = async () => runWithRealGitScmRuntime(async () => prepareGitReviewWorkspace({
                repoRoot,
                sourceTip: {
                    repository: { kind: 'github', deployment: 'https://forge.example', repository: 'contributor/repository' },
                    cloneUrl: sourceUrl,
                    branch: 'feature/auth',
                    sourceHeadSha: await runGit(remote, ['rev-parse', 'feature/auth']),
                    fetchRef: 'refs/heads/feature/auth',
                },
                assertFilesystemPathAuthorized: (path) => {
                    if (path.startsWith(outside)) throw new Error('Path is outside the allowed folders');
                },
            }));

            const first = await prepare();
            expect(first).toMatchObject({ branchName: 'review/feature/auth', created: true, currentness: { kind: 'currentAtObservedHead' } });
            expect(first.targetPath).not.toBe(held);
            await expect(runGit(first.targetPath, ['rev-parse', '--abbrev-ref', '@{upstream}'])).resolves.toBe('origin/feature/auth');

            // A commit made in the review folder and pushed reaches the pull request's own branch; the next round reuses the folder.
            await writeTrackedFile(first.targetPath, 'fix.txt', 'fixed\n');
            await runGit(first.targetPath, ['commit', '-m', 'fix']);
            await expect(runGit(first.targetPath, ['push'])).rejects.toThrow();
            await runGit(first.targetPath, ['push', 'origin', 'HEAD:feature/auth']);
            await expect(runGit(remote, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).resolves.toBe('feature/auth');
            await expect(prepare()).resolves.toMatchObject({ targetPath: first.targetPath, created: false, currentness: { kind: 'currentAtObservedHead' } });

            await expect(readFile(join(held, 'feature.txt'), 'utf8')).resolves.toBe('my own unfinished work\n');
            await expect(runGit(held, ['branch', '--show-current'])).resolves.toBe('feature/auth');
        } finally { await rm(root, { recursive: true, force: true }); }
    });

    it('fetches the provider-authorized source tip into a linked worktree without switching the selected root', async () => {
        const remoteRoot = await makeTempDir('git-review-workspace-remote-');
        const authorRoot = await makeTempDir('git-review-workspace-author-');
        const selectedRoot = await makeTempDir('git-review-workspace-selected-');
        const sourceUrl = 'https://forge.example/contributor/repository.git';

        try {
            await runGit(remoteRoot, ['init', '--bare']);
            await runGit(authorRoot, ['init']);
            await configureGitRepo(authorRoot);
            await runGit(authorRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(authorRoot, 'README.md', 'main\n');
            await runGit(authorRoot, ['commit', '-m', 'initial']);
            await runGit(authorRoot, ['remote', 'add', 'origin', remoteRoot]);
            await runGit(authorRoot, ['push', 'origin', 'main']);
            await runGit(authorRoot, ['switch', '-c', 'feature/auth']);
            await writeTrackedFile(authorRoot, 'feature.txt', 'feature\n');
            await runGit(authorRoot, ['commit', '-m', 'feature']);
            const sourceHeadSha = await runGit(authorRoot, ['rev-parse', 'HEAD']);
            await runGit(authorRoot, ['push', 'origin', 'feature/auth']);

            await runGit(selectedRoot, ['init']);
            await configureGitRepo(selectedRoot);
            await runGit(selectedRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(selectedRoot, 'README.md', 'main\n');
            await runGit(selectedRoot, ['commit', '-m', 'selected-initial']);
            const selectedHeadBefore = await runGit(selectedRoot, ['rev-parse', 'HEAD']);
            await runGit(selectedRoot, ['remote', 'add', 'fork', sourceUrl]);
            await runGit(selectedRoot, ['config', `url.file://${remoteRoot}.insteadOf`, sourceUrl]);

            const prepared = await runWithRealGitScmRuntime(() => prepareGitReviewWorkspace({
                repoRoot: selectedRoot,
                sourceTip: {
                    repository: {
                        kind: 'github',
                        deployment: 'https://forge.example',
                        repository: 'contributor/repository',
                    },
                    cloneUrl: sourceUrl,
                    branch: 'feature/auth',
                    sourceHeadSha,
                    fetchRef: 'refs/heads/feature/auth',
                },
            }));

            expect(prepared).toMatchObject({
                branchName: 'feature/auth',
                created: true,
                currentness: { kind: 'currentAtObservedHead' },
            });
            expect(await realpath(prepared.targetPath)).not.toBe(await realpath(selectedRoot));
            await expect(runGit(prepared.targetPath, ['rev-parse', 'HEAD'])).resolves.toBe(sourceHeadSha);
            // The branch came from this remote: a later commit counts as one to push, not as an unpublished branch.
            await writeTrackedFile(prepared.targetPath, 'fix.txt', 'fix\n');
            await runGit(prepared.targetPath, ['commit', '-m', 'fix']);
            await expect(runGit(prepared.targetPath, ['rev-parse', '--abbrev-ref', '@{upstream}'])).resolves.toBe('fork/feature/auth');
            await expect(runGit(prepared.targetPath, ['rev-list', '--count', '@{upstream}..HEAD'])).resolves.toBe('1');
            await expect(runGit(selectedRoot, ['rev-parse', 'HEAD'])).resolves.toBe(selectedHeadBefore);
            await expect(runGit(selectedRoot, ['branch', '--show-current'])).resolves.toBe('main');
        } finally {
            await rm(remoteRoot, { recursive: true, force: true });
            await rm(authorRoot, { recursive: true, force: true });
            await rm(selectedRoot, { recursive: true, force: true });
        }
    });

    it('rejects forbidden names and materializes the same nested target predicted by the UI policy', async () => {
        const repoRoot = await makeTempDir('git-materialize-forbidden-name-repo-');

        try {
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(repoRoot, 'README.md', 'main\n');
            await runGit(repoRoot, ['commit', '-m', 'initial']);

            await expect(runWithRealGitScmRuntime(() => createGitWorkspaceCheckoutAtDefaultPath({
                repoRoot,
                displayName: 'feature/@',
                baseRef: 'main',
                branchMode: 'new',
            }))).rejects.toThrow('Invalid Git worktree name');
            await expect(runWithRealGitScmRuntime(() => createGitWorkspaceCheckoutAtDefaultPath({
                repoRoot,
                displayName: 'feature.lock',
                baseRef: 'main',
                branchMode: 'new',
            }))).rejects.toThrow('Invalid Git worktree name');
            await expect(runGit(repoRoot, ['worktree', 'list', '--porcelain'])).resolves.not.toContain('.dev/worktree');

            const displayName = ' feature\\ auth..fix / nested ';
            const previewName = normalizeWorktreeDisplayName(displayName);
            const previewPath = join(repoRoot, ...buildWorktreeRelativePath(previewName).split('/'));
            const checkout = await runWithRealGitScmRuntime(() => createGitWorkspaceCheckoutAtDefaultPath({
                repoRoot,
                displayName,
                baseRef: 'main',
                branchMode: 'new',
            }));
            expect(await realpath(checkout.targetPath)).toBe(await realpath(previewPath));
            expect(checkout.branchName).toBe('feature/auth-fix/nested');
            await expect(runGit(previewPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).resolves.toBe(checkout.branchName);
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
        }
    });

    it('registers a linked worktree into a pre-populated target path without replacing imported files', async () => {
        const repoRoot = await makeTempDir('git-materialize-populated-repo-');
        const targetRoot = join(repoRoot, '.worktrees', 'feature-auth');

        try {
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(repoRoot, 'README.md', 'main\n');
            await runGit(repoRoot, ['commit', '-m', 'initial']);

            await mkdir(targetRoot, { recursive: true });
            await writeFile(join(targetRoot, 'README.md'), 'imported\n', 'utf8');
            await writeFile(join(targetRoot, 'notes.txt'), 'transferred\n', 'utf8');
            const unrelatedSibling = `${targetRoot}.happier-materialize-tmp`;
            await mkdir(unrelatedSibling);
            await writeFile(join(unrelatedSibling, 'user-notes.txt'), 'keep this\n', 'utf8');

            const materializedCheckout = await runWithRealGitScmRuntime(() => materializeGitWorkspaceCheckoutAtPath({
                repoRoot,
                targetPath: targetRoot,
                displayName: 'feature-auth',
                baseRef: 'main',
                branchMode: 'new',
            }));

            expect(materializedCheckout).toEqual({
                targetPath: targetRoot,
                branchName: 'feature-auth',
                reused: false,
            });
            await expect(runGit(targetRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])).resolves.toBe('feature-auth');
            await expect(runGit(targetRoot, ['rev-parse', '--git-common-dir'])).resolves.toBe(await realpath(join(repoRoot, '.git')));
            await expect(readFile(join(targetRoot, 'README.md'), 'utf8')).resolves.toBe('imported\n');
            await expect(readFile(join(targetRoot, 'notes.txt'), 'utf8')).resolves.toBe('transferred\n');
            await expect(readFile(join(unrelatedSibling, 'user-notes.txt'), 'utf8')).resolves.toBe('keep this\n');
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
        }
    });

    it('retains files added to its private temporary directory and still returns the checkout result', async () => {
        const repoRoot = await makeTempDir('git-materialize-late-temp-repo-');
        const targetRoot = join(repoRoot, '.worktrees', 'feature-auth');
        const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
        try {
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await writeTrackedFile(repoRoot, 'README.md', 'main\n');
            await runGit(repoRoot, ['commit', '-m', 'initial']);
            await mkdir(targetRoot, { recursive: true });
            await writeFile(join(targetRoot, 'README.md'), 'imported\n');
            const runtime = createRealGitScmBackendRuntimeServices();
            let privateTempPath = '';
            const checkout = await runWithGitScmCommandRunner(async command => {
                const result = await runtime.runCommand(command);
                if (result.success && command.args[0] === 'worktree' && command.args[1] === 'add'
                    && command.args.includes('--no-checkout')) {
                    privateTempPath = command.args[command.args.indexOf('--') + 1] ?? '';
                    await writeFile(join(privateTempPath, 'late-user-file.txt'), 'preserved\n');
                }
                return result;
            }, () => materializeGitWorkspaceCheckoutAtPath({ repoRoot, targetPath: targetRoot,
                displayName: 'feature-auth', baseRef: 'main', branchMode: 'new' }));
            expect(checkout).toMatchObject({ targetPath: targetRoot, reused: false });
            await expect(readFile(join(privateTempPath, 'late-user-file.txt'), 'utf8')).resolves.toBe('preserved\n');
            expect(warning).toHaveBeenCalledWith(expect.stringContaining(privateTempPath),
                { code: 'SCM_TEMPORARY_WORKTREE_RETAINED' });
        } finally {
            warning.mockRestore();
            await rm(repoRoot, { recursive: true, force: true });
        }
    });

    it('reuses a restored matching linked worktree at the default git-owned path instead of creating a suffixed checkout', async () => {
        const repoRoot = await makeTempDir('git-materialize-create-restored-repo-');
        const originalWorktreeRoot = await makeTempDir('git-materialize-create-restored-original-');

        try {
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(repoRoot, 'README.md', 'main\n');
            await runGit(repoRoot, ['commit', '-m', 'initial']);
            await runGit(repoRoot, ['branch', 'feature/auth']);
            await runGit(repoRoot, ['worktree', 'add', originalWorktreeRoot, 'feature/auth']);

            const restoredRoot = join(repoRoot, '.dev', 'worktree', 'feature', 'auth');
            await mkdir(join(repoRoot, '.dev', 'worktree', 'feature'), { recursive: true });
            await cp(originalWorktreeRoot, restoredRoot, { recursive: true });

            const createdCheckout = await runWithRealGitScmRuntime(() => createGitWorkspaceCheckoutAtDefaultPath({
                repoRoot,
                displayName: 'feature/auth',
                baseRef: 'main',
                branchMode: 'new',
            }));
            const restoredIdentity = await runWithRealGitScmRuntime(() => inspectGitCheckoutIdentity({ cwd: restoredRoot }));

            expect(createdCheckout).toEqual({
                targetPath: restoredIdentity?.registeredWorktreePath,
                branchName: 'feature/auth',
                reused: true,
            });
            expect(restoredIdentity).toEqual(expect.objectContaining({
                branchName: 'feature/auth',
                registeredWorktreePath: createdCheckout.targetPath,
            }));
            await expect(runGit(repoRoot, ['worktree', 'list', '--porcelain'])).resolves.not.toContain(
                `worktree ${join(repoRoot, '.dev', 'worktree', 'feature', 'auth-2')}`,
            );
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
            await rm(originalWorktreeRoot, { recursive: true, force: true });
        }
    });

    it('rejoins one matching default-path worktree when identical creation requests race', async () => {
        const repoRoot = await makeTempDir('git-materialize-concurrent-rejoin-repo-');

        try {
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(repoRoot, 'README.md', 'main\n');
            await runGit(repoRoot, ['commit', '-m', 'initial']);

            const [first, second] = await runWithRealGitScmRuntime(async () => await Promise.all([
                createGitWorkspaceCheckoutAtDefaultPath({
                    repoRoot, displayName: 'workflow-run-1-root-1', baseRef: 'HEAD', branchMode: 'new',
                }),
                createGitWorkspaceCheckoutAtDefaultPath({
                    repoRoot, displayName: 'workflow-run-1-root-1', baseRef: 'HEAD', branchMode: 'new',
                }),
            ]));

            expect(await realpath(second.targetPath)).toBe(await realpath(first.targetPath));
            expect(second.branchName).toBe(first.branchName);
            expect([first.reused, second.reused].sort()).toEqual([false, true]);
            await expect(runGit(repoRoot, ['branch', '--list', 'workflow-run-1-root-1-2'])).resolves.toBe('');
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
        }
    });

    const existingWorktreeFolders = process.platform === 'win32' ? ['checkout'] : ['checkout', 'checkout '];
    it.each([
        ['a new branch', { displayName: 'same-start', branchMode: 'new' }, false],
        ['a new branch, started from another worktree', { displayName: 'same-start', branchMode: 'new' }, true],
        ['an existing branch', { displayName: 'feature', branchMode: 'existing' }, false],
        ['an existing branch held by another folder', { displayName: 'feature', branchMode: 'existing', elsewhere: true }, false],
    ] as const)('gives a second start of %s the files the first is still copying', async (_name, { displayName, branchMode, ...first }, fromLinked) => {
        const repo = await makeRepoWithIncludedFile();
        const outside = `${repo}-outside`;
        const linked = `${repo}-linked`;
        try {
            await runGit(repo, ['worktree', 'add', '--detach', linked]);
            const { started, resume, path } = await startPausedInCopy(startCheckout, repo,
                { displayName, branchMode, ...('elsewhere' in first ? { targetPath: outside } : {}) });
            const second = runWithRealGitScmRuntime(() => startCheckout(fromLinked ? linked : repo, { displayName, branchMode }))
                .then(async result => ({ result, file: await readFile(join(result.targetPath, '.env.local'), 'utf8').catch(() => null) }));
            await settledWithin(second, 1_500);
            resume();
            expect(await started).toMatchObject({ targetPath: path, created: true });
            expect(await second).toEqual({ result: expect.objectContaining({ targetPath: path, created: false }), file: 'MODE=local\n' });
        } finally {
            await Promise.all([repo, outside, linked].map(path => rm(path, { recursive: true, force: true })));
        }
    });

    it.each(['copy', 'add'] as const)('does not return a path that is gone when the %s of the first start fails', async failure => {
        const repo = await makeRepoWithIncludedFile();
        try {
            const { started, resume, path } = await startPausedInCopy(startCheckout, repo, { displayName: 'feature', branchMode: 'existing' }, failure);
            const first = started.then(result => result.created, () => 'failed');
            const second = runWithRealGitScmRuntime(() => startCheckout(repo, { displayName: 'feature', branchMode: 'existing' }));
            expect(await settledWithin(second, 1_500)).toBe(false);
            resume();
            expect(await first).toBe(failure === 'add' ? 'failed' : true);
            // A failed copy leaves a usable worktree. A failed add took it away, so the second start makes it.
            expect(await second).toMatchObject({ targetPath: path, created: failure === 'add' });
            expect(await runGit(path, ['branch', '--show-current'])).toBe('feature');
            if (failure === 'add') expect(await readFile(join(path, '.env.local'), 'utf8')).toBe('MODE=local\n');
        } finally {
            await rm(repo, { recursive: true, force: true });
        }
    });

    it('stops waiting for the first start when the second is cancelled', async () => {
        const repo = await makeRepoWithIncludedFile();
        try {
            const { started, resume, path } = await startPausedInCopy(startCheckout, repo, { displayName: 'feature', branchMode: 'existing' });
            const cancellation = new AbortController();
            const second = runWithRealGitScmRuntime(() => createGitWorkspaceCheckoutAtDefaultPath({ repoRoot: repo, displayName: 'feature',
                baseRef: null, branchMode: 'existing', signal: cancellation.signal })).catch((error: unknown) => error);
            try {
                expect(await settledWithin(second, 1_500)).toBe(false);
                cancellation.abort(new Error('cancelled by the person'));
                expect(await settledWithin(second, 5_000)).toBe(true);
            } finally { resume(); }
            expect(await second).toEqual(new Error('cancelled by the person'));
            await started;
            expect(await readFile(join(path, '.env.local'), 'utf8')).toBe('MODE=local\n');
        } finally {
            await rm(repo, { recursive: true, force: true });
        }
    });

    it('reuses a worktree at once while the removal of another one waits in its cleanup', async () => {
        const repo = await makeRepoWithIncludedFile();
        try {
            const begin = (displayName: string) => runWithRealGitScmRuntime(() => startCheckout(repo, { displayName, branchMode: 'new' }));
            const removed = await begin('removed');
            const kept = await begin('kept');
            let asked!: () => void; let answer!: () => void;
            const waiting = new Promise<void>(resolve => { asked = resolve; });
            const answered = new Promise<void>(resolve => { answer = resolve; });
            const removal = runWithRealGitScmRuntime(() => createGitBackend().worktreeRemove({
                context: { ...startContext(repo), beforeFilesystemMutation: async () => { asked(); await answered; } },
                request: { cwd: repo, worktreePath: removed.targetPath, confirmed: true, authorizationToken: 'remove-worktree' } }));
            await waiting;
            const again = begin('kept');
            try { expect(await settledWithin(again, 10_000)).toBe(true); } finally { answer(); }
            expect(await again).toMatchObject({ targetPath: kept.targetPath, created: false });
            expect(await removal).toMatchObject({ success: true });
        } finally {
            await rm(repo, { recursive: true, force: true });
        }
    });

    it('does not make a start in another repository wait', async () => {
        const repo = await makeRepoWithIncludedFile();
        const other = await makeRepoWithIncludedFile();
        try {
            const begin = () => runWithRealGitScmRuntime(() => startCheckout(other, { displayName: 'feature', branchMode: 'existing' }));
            await begin();
            const { started, resume } = await startPausedInCopy(startCheckout, repo, { displayName: 'feature', branchMode: 'existing' });
            try { expect(await settledWithin(begin(), 10_000)).toBe(true); } finally { resume(); }
            await started;
        } finally {
            await Promise.all([repo, other].map(path => rm(path, { recursive: true, force: true })));
        }
    });

    it.each(existingWorktreeFolders)('reuses the worktree holding an existing branch at "%s"', async (folder) => {
        const repoRoot = await makeTempDir('git-materialize-existing-branch-repo-');
        const worktreesDir = await makeTempDir('git-materialize-existing-branch-worktree-');
        const existingWorktreeRoot = join(worktreesDir, folder);

        try {
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(repoRoot, 'README.md', 'main\n');
            await runGit(repoRoot, ['commit', '-m', 'initial']);
            await runGit(repoRoot, ['branch', 'feature/auth']);
            await runGit(repoRoot, ['worktree', 'add', existingWorktreeRoot, 'feature/auth']);

            const materialized = await runWithRealGitScmRuntime(() => createGitWorkspaceCheckoutAtDefaultPath({
                repoRoot,
                displayName: 'feature/auth',
                baseRef: 'main',
                branchMode: 'existing',
            }));

            expect(await realpath(materialized.targetPath)).toBe(await realpath(existingWorktreeRoot));
            expect(materialized).toMatchObject({
                branchName: 'feature/auth',
                reused: true,
            });
            await expect(runGit(repoRoot, ['branch', '--list', 'feature/auth-2']))
                .resolves.toBe('');
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
            await rm(worktreesDir, { recursive: true, force: true });
        }
    });

    it.each([
        { present: 'both branches', branches: ['feature/my--branch', 'feature/my-branch'] },
        { present: 'only the exact branch', branches: ['feature/my--branch'] },
    ])('opens an existing branch under its exact name with $present', async ({ branches }) => {
        const repoRoot = await makeTempDir('git-materialize-exact-branch-');
        try {
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['commit', '--allow-empty', '-m', 'initial']);
            for (const branch of branches) await runGit(repoRoot, ['branch', branch]);
            const open = (displayName: string) => runWithRealGitScmRuntime(() => createGitWorkspaceCheckoutAtDefaultPath({
                repoRoot, displayName, baseRef: null, branchMode: 'existing',
            }));

            const opened = new Map<string, string>();
            for (const branch of branches) {
                const checkout = await open(branch);
                expect(checkout).toMatchObject({ branchName: branch, reused: false });
                opened.set(branch, checkout.targetPath);
            }
            // The two names share one default folder name; opening the second never takes over the first.
            expect(new Set(opened.values()).size).toBe(branches.length);
            for (const [branch, targetPath] of opened) {
                await expect(runGit(targetPath, ['symbolic-ref', '--short', 'HEAD'])).resolves.toBe(branch);
                await expect(open(branch)).resolves.toMatchObject({ branchName: branch, reused: true });
            }
            await expect(runGit(repoRoot, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/feature']))
                .resolves.toBe(branches.join('\n'));
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
        }
    });

    it('does not read a revision expression as an existing branch', async () => {
        const repoRoot = await makeTempDir('git-materialize-revision-expression-');
        try {
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['commit', '--allow-empty', '-m', 'first']);
            await runGit(repoRoot, ['commit', '--allow-empty', '-m', 'second']);
            await expect(runWithRealGitScmRuntime(() => createGitWorkspaceCheckoutAtDefaultPath({
                repoRoot, displayName: 'main~1', baseRef: null, branchMode: 'existing',
            }))).rejects.toThrow();
            await expect(runGit(repoRoot, ['worktree', 'list'])).resolves.not.toContain('\n');
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
        }
    });

    it.each([
        { branch: 'feature/my--branch', sibling: 'feature/my-branch' },
        { branch: 'feature/fix.lock-', sibling: 'feature/fix-lock' },
    ])('prepares and tracks the exact review branch $branch', async ({ branch, sibling }) => {
        const root = await makeTempDir('git-review-exact-branch-');
        const repoRoot = join(root, 'checkout');
        const remote = join(root, 'remote.git');
        try {
            await mkdir(repoRoot);
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['commit', '--allow-empty', '-m', 'base']);
            await runGit(repoRoot, ['branch', sibling]);
            const siblingHead = await runGit(repoRoot, ['rev-parse', 'HEAD']);
            if (branch === 'feature/my--branch') {
                await runGit(repoRoot, ['worktree', 'add', join(repoRoot, '.dev', 'worktree', sibling), sibling]);
            }
            const tree = await runGit(repoRoot, ['rev-parse', 'HEAD^{tree}']);
            const head = await runGit(repoRoot, ['commit-tree', tree, '-p', 'HEAD', '-m', 'review subject']);
            await runGit(repoRoot, ['init', '--bare', remote]);
            await runGit(repoRoot, ['push', remote, `${head}:refs/heads/${branch}`]);
            const cloneUrl = 'https://forge.example/example/project.git';
            await runGit(repoRoot, ['config', `url.${pathToFileURL(remote).href}.insteadOf`, cloneUrl]);
            await runGit(repoRoot, ['remote', 'add', 'origin', cloneUrl]);

            const prepared = await runWithRealGitScmRuntime(() => prepareGitReviewWorkspace({ repoRoot, sourceTip: {
                repository: { kind: 'github', deployment: 'https://forge.example', repository: 'example/project' },
                cloneUrl, branch, sourceHeadSha: head, fetchRef: `refs/heads/${branch}`,
            } }));

            expect(prepared).toMatchObject({ branchName: branch, created: true });
            await expect(runGit(prepared.targetPath, ['symbolic-ref', '--short', 'HEAD'])).resolves.toBe(branch);
            await expect(runGit(prepared.targetPath, ['rev-parse', 'HEAD'])).resolves.toBe(head);
            await expect(runGit(prepared.targetPath, ['rev-parse', '--abbrev-ref', '@{upstream}']))
                .resolves.toBe(`origin/${branch}`);
            await expect(runGit(repoRoot, ['rev-parse', sibling])).resolves.toBe(siblingHead);
            await expect(runWithRealGitScmRuntime(() => prepareGitReviewWorkspace({ repoRoot, sourceTip: {
                repository: { kind: 'github', deployment: 'https://forge.example', repository: 'example/project' },
                cloneUrl, branch: 'feature/fix.lock', sourceHeadSha: head, fetchRef: 'refs/heads/feature/fix.lock',
            } }))).rejects.toThrow();
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('returns the rebound registered worktree path when explicit materialization repairs a restored checkout', async () => {
        const repoRoot = await makeTempDir('git-materialize-realize-restored-repo-');
        const originalWorktreeRoot = await makeTempDir('git-materialize-realize-restored-original-');
        const restoredRoot = join(repoRoot, '.worktrees', 'feature-auth');

        try {
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(repoRoot, 'README.md', 'main\n');
            await runGit(repoRoot, ['commit', '-m', 'initial']);
            await runGit(repoRoot, ['branch', 'feature-auth']);
            await runGit(repoRoot, ['worktree', 'add', originalWorktreeRoot, 'feature-auth']);

            await mkdir(join(repoRoot, '.worktrees'), { recursive: true });
            await cp(originalWorktreeRoot, restoredRoot, { recursive: true });

            const materializedCheckout = await runWithRealGitScmRuntime(() => materializeGitWorkspaceCheckoutAtPath({
                repoRoot,
                targetPath: restoredRoot,
                displayName: 'feature-auth',
                baseRef: 'main',
                branchMode: 'new',
            }));
            const restoredIdentity = await runWithRealGitScmRuntime(() => inspectGitCheckoutIdentity({ cwd: restoredRoot }));

            expect(materializedCheckout).toEqual({
                targetPath: restoredIdentity?.registeredWorktreePath,
                branchName: 'feature-auth',
                reused: true,
            });
            expect(restoredIdentity).toEqual(expect.objectContaining({
                branchName: 'feature-auth',
                registeredWorktreePath: materializedCheckout.targetPath,
            }));
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
            await rm(originalWorktreeRoot, { recursive: true, force: true });
        }
    });

    it('restores an existing branch at its exact path when Git still has a stale linked-worktree registration', async () => {
        const repoRoot = await makeTempDir('git-materialize-stale-registration-repo-');
        const targetRoot = join(repoRoot, '.worktrees', 'feature-auth');

        try {
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(repoRoot, 'README.md', 'main\n');
            await runGit(repoRoot, ['commit', '-m', 'initial']);
            await runGit(repoRoot, ['branch', 'feature-auth']);
            await runGit(repoRoot, ['worktree', 'add', targetRoot, 'feature-auth']);
            await rm(targetRoot, { recursive: true, force: true });

            const staleRegistration = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);
            expect(staleRegistration).toContain('branch refs/heads/feature-auth');
            expect(staleRegistration).toContain('prunable gitdir file points to non-existent location');

            const materialized = await runWithRealGitScmRuntime(() => materializeGitWorkspaceCheckoutAtPath({
                repoRoot,
                targetPath: targetRoot,
                displayName: 'feature-auth',
                baseRef: null,
                branchMode: 'existing',
            }));
            const identity = await runWithRealGitScmRuntime(() => inspectGitCheckoutIdentity({ cwd: targetRoot }));

            expect(materialized).toEqual({
                targetPath: await realpath(targetRoot),
                branchName: 'feature-auth',
                reused: false,
            });
            expect(identity).toEqual(expect.objectContaining({
                branchName: 'feature-auth',
                registeredWorktreePath: await realpath(targetRoot),
            }));
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
        }
    });

    it('creates a new branch at a path whose earlier linked worktree was deleted by hand', async () => {
        const repoRoot = await makeTempDir('git-materialize-stale-path-repo-');
        const targetRoot = join(await makeTempDir('git-materialize-stale-path-target-'), 'prepared');

        try {
            await runGit(repoRoot, ['init']);
            await configureGitRepo(repoRoot);
            await runGit(repoRoot, ['branch', '-M', 'main']);
            await writeTrackedFile(repoRoot, 'README.md', 'main\n');
            await runGit(repoRoot, ['commit', '-m', 'initial']);
            await runGit(repoRoot, ['worktree', 'add', '-b', 'earlier-prepare', targetRoot]);
            await rm(targetRoot, { recursive: true, force: true });
            expect(await runGit(repoRoot, ['worktree', 'list', '--porcelain']))
                .toContain('prunable gitdir file points to non-existent location');

            const materialized = await runWithRealGitScmRuntime(() => materializeGitWorkspaceCheckoutAtPath({
                repoRoot,
                targetPath: targetRoot,
                displayName: 'next-prepare',
                baseRef: null,
                branchMode: 'new',
            }));
            const identity = await runWithRealGitScmRuntime(() => inspectGitCheckoutIdentity({ cwd: targetRoot }));

            expect(materialized).toMatchObject({ branchName: 'next-prepare', reused: false });
            expect(identity).toEqual(expect.objectContaining({
                branchName: 'next-prepare',
                registeredWorktreePath: await realpath(targetRoot),
            }));
        } finally {
            await rm(repoRoot, { recursive: true, force: true });
            await rm(join(targetRoot, '..'), { recursive: true, force: true });
        }
    });

    it('enforces real-Git subprocess spawn budgets on warm worktree reuse and cold create (W100B-2)', async () => {
        const root = await realpath(await makeTempDir('git-materialize-spawn-budget-'));
        const repoRoot = join(root, 'repo');

        try {
            await mkdir(repoRoot, { recursive: true });
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await writeTrackedFile(repoRoot, 'README.md', 'main\n');
            await runGit(repoRoot, ['commit', '-m', 'initial']);
            await runGit(repoRoot, ['branch', 'existing-cold']);
            await runGit(repoRoot, ['branch', 'warm-reuse']);
            await runGit(repoRoot, ['branch', 'elsewhere-branch']);

            const elsewherePath = join(root, 'elsewhere-wt');
            await runGit(repoRoot, ['worktree', 'add', elsewherePath, 'elsewhere-branch']);

            const warmTargetPath = join(root, 'worktrees', 'warm-reuse');
            const coldExistingPath = join(root, 'worktrees', 'existing-cold');
            const coldNewPath = join(root, 'worktrees', 'new-cold');
            const elsewhereRequestedPath = join(root, 'worktrees', 'elsewhere-requested');

            const real = createRealGitScmBackendRuntimeServices();
            const authorizedPaths: string[] = [];
            const assertFilesystemPathAuthorized = (targetPath: string) => {
                authorizedPaths.push(targetPath);
                if (!targetPath.startsWith(root)) {
                    throw new Error(`Unauthorized path: ${targetPath}`);
                }
            };

            const measureSpawns = async <T>(label: string, fn: () => Promise<T>) => {
                const calls: string[][] = [];
                const result = await runWithGitScmCommandRunner(async (input) => {
                    calls.push([...input.args]);
                    return await real.runCommand(input);
                }, fn);
                const worktreeListCount = calls.filter(
                    (args) => args[0] === 'worktree' && args[1] === 'list',
                ).length;
                console.log(
                    `[W100B-2 telemetry] ${label}: totalGitSpawns=${calls.length} worktreeList=${worktreeListCount}`
                    + ` cmds=${JSON.stringify(calls.map((args) => args.slice(0, 3).join(' ')))}`,
                );
                return { result, calls, worktreeListCount };
            };

            // Seed warm worktree first via cold existing create so we test real on-disk state.
            const seeded = await runWithRealGitScmRuntime(() => materializeGitWorkspaceCheckoutAtPath({
                repoRoot,
                targetPath: warmTargetPath,
                displayName: 'warm-reuse',
                baseRef: null,
                branchMode: 'existing',
                assertFilesystemPathAuthorized,
            }));
            expect(seeded).toMatchObject({ branchName: 'warm-reuse', reused: false });

            // (a) Warm worktree reuse at targetPath
            const warmReuse = await measureSpawns('warm-reuse', () => materializeGitWorkspaceCheckoutAtPath({
                repoRoot,
                targetPath: warmTargetPath,
                displayName: 'warm-reuse',
                baseRef: null,
                branchMode: 'existing',
                assertFilesystemPathAuthorized,
            }));
            expect(warmReuse.result).toMatchObject({
                targetPath: await realpath(warmTargetPath),
                branchName: 'warm-reuse',
                reused: true,
            });

            // (b) Cold existing branch worktree create
            const coldExisting = await measureSpawns('cold-existing', () => materializeGitWorkspaceCheckoutAtPath({
                repoRoot,
                targetPath: coldExistingPath,
                displayName: 'existing-cold',
                baseRef: null,
                branchMode: 'existing',
                assertFilesystemPathAuthorized,
            }));
            expect(coldExisting.result).toMatchObject({
                targetPath: await realpath(coldExistingPath),
                branchName: 'existing-cold',
                reused: false,
            });
            await expect(runGit(coldExistingPath, ['branch', '--show-current'])).resolves.toBe('existing-cold');

            // (c) Cold new branch worktree create
            const coldNew = await measureSpawns('cold-new', () => materializeGitWorkspaceCheckoutAtPath({
                repoRoot,
                targetPath: coldNewPath,
                displayName: 'new-cold',
                baseRef: 'main',
                branchMode: 'new',
                assertFilesystemPathAuthorized,
            }));
            expect(coldNew.result).toMatchObject({
                targetPath: await realpath(coldNewPath),
                branchName: 'new-cold',
                reused: false,
            });
            await expect(runGit(coldNewPath, ['branch', '--show-current'])).resolves.toBe('new-cold');

            // (d) Reuse existing branch already checked out at a non-default path
            const elsewhereReuse = await measureSpawns('existing-elsewhere-reuse', () => materializeGitWorkspaceCheckoutAtPath({
                repoRoot,
                targetPath: elsewhereRequestedPath,
                displayName: 'elsewhere-branch',
                baseRef: null,
                branchMode: 'existing',
                assertFilesystemPathAuthorized,
            }));
            expect(elsewhereReuse.result).toMatchObject({
                targetPath: await realpath(elsewherePath),
                branchName: 'elsewhere-branch',
                reused: true,
            });

            expect(warmReuse.calls.length).toBeLessThanOrEqual(6);
            expect(warmReuse.worktreeListCount).toBe(0);
            expect(coldExisting.calls.length).toBeLessThanOrEqual(4);
            expect(coldExisting.worktreeListCount).toBe(1);
            expect(coldNew.calls.length).toBeLessThanOrEqual(4);
            expect(coldNew.worktreeListCount).toBe(1);
            expect(elsewhereReuse.worktreeListCount).toBe(1);
            expect(authorizedPaths.length).toBeGreaterThan(0);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('preserves unauthorized mutation-path refusal across direct, existing-branch, and populated-directory paths', async () => {
        const root = await realpath(await makeTempDir('git-materialize-auth-refusal-'));
        const allowedRoot = join(root, 'allowed');
        const forbiddenRoot = join(root, 'forbidden');
        const repoRoot = join(allowedRoot, 'repo');

        try {
            await mkdir(repoRoot, { recursive: true });
            await mkdir(forbiddenRoot, { recursive: true });
            await runGit(repoRoot, ['init', '-b', 'main']);
            await configureGitRepo(repoRoot);
            await writeTrackedFile(repoRoot, 'README.md', 'main\n');
            await runGit(repoRoot, ['commit', '-m', 'initial']);
            await runGit(repoRoot, ['branch', 'outside-branch']);
            const outsideWorktree = join(forbiddenRoot, 'outside-wt');
            await runGit(repoRoot, ['worktree', 'add', outsideWorktree, 'outside-branch']);

            const real = createRealGitScmBackendRuntimeServices();
            const assertOnlyAllowed = (targetPath: string) => {
                if (!targetPath.startsWith(allowedRoot)) {
                    throw new Error(`Path outside allowed root: ${targetPath}`);
                }
            };

            // 1. Direct unauthorized targetPath refuses immediately with 0 git spawns.
            const directCalls: string[][] = [];
            await expect(runWithGitScmCommandRunner(async (input) => {
                directCalls.push([...input.args]);
                return await real.runCommand(input);
            }, () => materializeGitWorkspaceCheckoutAtPath({
                repoRoot,
                targetPath: join(forbiddenRoot, 'new-wt'),
                displayName: 'direct-denied',
                baseRef: 'main',
                branchMode: 'new',
                assertFilesystemPathAuthorized: assertOnlyAllowed,
            }))).rejects.toThrow('Path outside allowed root');
            expect(directCalls).toHaveLength(0);

            // 2. Existing branch checked out outside allowedRoot refuses before reuse.
            const outsideCalls: string[][] = [];
            await expect(runWithGitScmCommandRunner(async (input) => {
                outsideCalls.push([...input.args]);
                return await real.runCommand(input);
            }, () => materializeGitWorkspaceCheckoutAtPath({
                repoRoot,
                targetPath: join(allowedRoot, 'wt-outside-branch'),
                displayName: 'outside-branch',
                baseRef: null,
                branchMode: 'existing',
                assertFilesystemPathAuthorized: assertOnlyAllowed,
            }))).rejects.toThrow('Path outside allowed root');
            expect(outsideCalls.filter((args) => args[0] === 'worktree' && args[1] === 'list')).toHaveLength(1);

            // 3. Populated target directory whose parent is unauthorized refuses before mkdtemp.
            const populatedTarget = join(allowedRoot, 'populated-target');
            await mkdir(populatedTarget, { recursive: true });
            await writeFile(join(populatedTarget, 'existing.txt'), 'keep\n', 'utf8');
            await expect(runWithRealGitScmRuntime(() => materializeGitWorkspaceCheckoutAtPath({
                repoRoot,
                targetPath: populatedTarget,
                displayName: 'populated-denied',
                baseRef: 'main',
                branchMode: 'new',
                assertFilesystemPathAuthorized: (targetPath) => {
                    if (targetPath === allowedRoot) {
                        throw new Error('Parent directory unauthorized');
                    }
                },
            }))).rejects.toThrow('Parent directory unauthorized');
            await expect(access(join(populatedTarget, '.git'))).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});

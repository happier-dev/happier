import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { runWithBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import {
    createRealGitScmBackendRuntimeServices,
    runWithGitScmCommandRunner,
    runWithRealGitScmRuntime,
} from '../testkit/scmRuntime.test-support.js';
import { readRepositoryFileSystem } from '../repositoryFileSystem.js';
import { runGitWorktreeAdd } from './gitWorktreeAdd.js';
import { gitWorktreeCreate, gitWorktreeRemove } from './worktreeOperations.js';
import { copyWorktreeIncludeFiles } from './worktreeInclude.js';

const roots: string[] = [];
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

afterEach(async () => {
    await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function createRepoFixture() {
    const root = await mkdtemp(join(tmpdir(), 'happier-worktreeinclude-'));
    roots.push(root);
    const repo = join(root, 'repo');
    await mkdir(repo);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.name', 'Fixture');
    git(repo, 'config', 'user.email', 'fixture@example.invalid');
    await writeFile(join(repo, '.gitignore'), '.env.local\n.env.symlink\napps/*/.env.local\nnested/**/local.cfg\nlinked-dir/\n');
    await writeFile(join(repo, 'tracked.txt'), 'tracked-original\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'initial');
    return { root, repo };
}

describe('.worktreeinclude safe copy on worktree creation', () => {
    it('does not enumerate unrelated ignored files for a narrow include glob', async () => {
        const { root, repo } = await createRepoFixture();
        const worktreePath = join(root, 'wt-narrow-include');
        git(repo, 'worktree', 'add', '-b', 'narrow-include', worktreePath);
        for (const checkout of [repo, worktreePath]) {
            await writeFile(join(checkout, '.gitignore'), '.env.local\n.environment.cfg\nnode_modules/\n');
        }
        await writeFile(join(repo, '.env.local'), 'MODE=local\n');
        await writeFile(join(repo, '.environment.cfg'), 'literal\n');
        for (let packageIndex = 0; packageIndex < 6; packageIndex += 1) {
            const dir = join(repo, 'node_modules', `dep-${packageIndex}`);
            await mkdir(dir, { recursive: true });
            await Promise.all(Array.from({ length: 50 }, (_, index) => writeFile(join(dir, `file-${index}.js`), '')));
        }
        await writeFile(join(repo, '.worktreeinclude'), '.env.*\n.environment.cfg\n');
        const gitRuntime = createRealGitScmBackendRuntimeServices();
        const ignoredEnumerationSizes: number[] = [];
        const result = await runWithBackendRuntimeServices({
            ...gitRuntime,
            async runCommand(input) {
                const result = await gitRuntime.runCommand(input);
                if (input.args[0] === 'ls-files' && input.args.includes('--ignored')) {
                    ignoredEnumerationSizes.push(result.stdout.split('\0').filter(Boolean).length);
                }
                return result;
            },
        }, () => copyWorktreeIncludeFiles({ repoRoot: repo, worktreePath }));
        expect(result).toEqual({ copiedPaths: ['.environment.cfg', '.env.local'], skippedPaths: [], refusedPaths: [] });
        expect(ignoredEnumerationSizes).toEqual([2]);
    });

    it.each(['source', 'destination'] as const)('reports a failed %s ignore check as copy_failed without copying or skipping', async (failureLocation) => {
        const { root, repo } = await createRepoFixture();
        const worktreePath = join(root, 'wt-ignore-failure');
        git(repo, 'worktree', 'add', '-b', 'ignore-failure', worktreePath);
        await writeFile(join(repo, '.env.local'), 'SECRET=local\n');
        await writeFile(join(repo, '.worktreeinclude'), '.env.local\n');
        // Inject failure only at the OS/Git boundary; real filesystem and copy owner remain active.
        const result = await runWithGitScmCommandRunner(async (input) => {
            if (input.args[0] === 'check-ignore' && input.cwd === (failureLocation === 'source' ? repo : worktreePath)) {
                return { success: false, stdout: '', stderr: 'Git ignore check failed', exitCode: 2 };
            }
            const stdout = execFileSync(input.command, input.args, { cwd: input.cwd, input: input.stdin, encoding: 'utf8' });
            return { success: true, stdout, stderr: '', exitCode: 0 };
        }, () => copyWorktreeIncludeFiles({ repoRoot: repo, worktreePath }));
        expect(result).toEqual({ copiedPaths: [], skippedPaths: [], refusedPaths: [{ path: '.env.local', reason: 'copy_failed' }] });
        await expect(access(join(worktreePath, '.env.local'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it.each(['source', 'destination'] as const)('preserves a real %s ignore no-match as an ordinary skip or refusal', async (noMatchLocation) => {
        const { root, repo } = await createRepoFixture();
        const worktreePath = join(root, 'wt-not-ignored');
        git(repo, 'worktree', 'add', '-b', 'not-ignored', worktreePath);
        const file = noMatchLocation === 'source' ? 'not-ignored.txt' : '.env.local';
        if (noMatchLocation === 'destination') await writeFile(join(worktreePath, '.gitignore'), '');
        await writeFile(join(repo, file), 'local config\n');
        await writeFile(join(repo, '.worktreeinclude'), `${file}\n`);
        const result = await runWithRealGitScmRuntime(() => copyWorktreeIncludeFiles({ repoRoot: repo, worktreePath }));
        expect(result).toEqual({
            copiedPaths: [],
            skippedPaths: noMatchLocation === 'source' ? [file] : [],
            refusedPaths: noMatchLocation === 'destination' ? [{ path: file, reason: 'not_ignored_in_destination' }] : [],
        });
        await expect(access(join(worktreePath, file))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it.each([
        { name: 'a lone path', lines: ['build/./report.local'] },
        { name: 'the same path beside an unrelated glob', lines: ['build/./report.local', 'logs/*.txt'] },
        { name: 'a glob', lines: ['./build/.//report*'] },
    ])('copies $name written with a harmless ./ inside', async ({ lines }) => {
        const { root, repo } = await createRepoFixture();
        const worktreePath = join(root, 'wt-dot-segments');
        git(repo, 'worktree', 'add', '-b', 'dot-segments', worktreePath);
        await mkdir(join(repo, 'build'), { recursive: true });
        await writeFile(join(repo, 'build', 'report.local'), 'local report\n');
        await writeFile(join(repo, '.gitignore'), 'build/\nlogs/\n');
        await writeFile(join(worktreePath, '.gitignore'), 'build/\nlogs/\n');
        await writeFile(join(repo, '.worktreeinclude'), `${lines.join('\n')}\n`);
        const result = await runWithRealGitScmRuntime(() => copyWorktreeIncludeFiles({ repoRoot: repo, worktreePath }));
        expect(result).toEqual({ copiedPaths: ['build/report.local'], skippedPaths: [], refusedPaths: [] });
        await expect(readFile(join(worktreePath, 'build', 'report.local'), 'utf8')).resolves.toBe('local report\n');
    });

    it('copies gitignored entries and globs, refuses traversal and symlinks, and never overwrites existing files', async () => {
        const { root, repo } = await createRepoFixture();

        // Secret outside repo root
        const outsideSecret = join(root, 'outside-secret.txt');
        await writeFile(outsideSecret, 'TOP_SECRET=1\n');

        // Valid gitignored files
        await writeFile(join(repo, '.env.local'), 'API_KEY=local-dev\n');
        await mkdir(join(repo, 'apps', 'web'), { recursive: true });
        await writeFile(join(repo, 'apps', 'web', '.env.local'), 'WEB_KEY=123\n');

        await mkdir(join(repo, 'nested', 'team', 'app'), { recursive: true });
        await writeFile(join(repo, 'nested', 'team', 'app', 'local.cfg'), 'nested app config\n');
        await writeFile(join(repo, 'nested', 'local.cfg'), 'top-level config\n');
        await writeFile(join(repo, 'nested', 'team', 'notes.txt'), 'not ignored\n');

        // Symlinked file inside repo
        await symlink(outsideSecret, join(repo, '.env.symlink'));

        // Symlinked directory inside repo pointing outside
        const externalDir = join(root, 'external-dir');
        await mkdir(externalDir);
        await writeFile(join(externalDir, '.env.local'), 'ESCAPED=1\n');
        await symlink(externalDir, join(repo, 'linked-dir'));

        // Untracked but NOT gitignored file
        await writeFile(join(repo, 'not-ignored.txt'), 'should not copy\n');

        await writeFile(
            join(repo, '.worktreeinclude'),
            [
                '# Local environment files',
                '',
                '.env.local',
                'apps/*/.env.local',
                'nested/**/local.cfg',
                '../outside-secret.txt',
                '/etc/passwd',
                '.env.symlink',
                'linked-dir/.env.local',
                'tracked.txt',
                'not-ignored.txt',
            ].join('\n'),
        );

        const created = await runWithRealGitScmRuntime(() => gitWorktreeCreate({
            context: {
                cwd: repo,
                projectKey: repo,
                detection: { isRepo: true, rootPath: repo, mode: '.git' },
            },
            request: {
                cwd: repo,
                displayName: 'feature-include',
            },
        }));

        expect(created.success).toBe(true);
        if (!created.success) return;

        // Copied gitignored files exist with exact content
        expect(await readFile(join(created.worktreePath, '.env.local'), 'utf8')).toBe('API_KEY=local-dev\n');
        expect(await readFile(join(created.worktreePath, 'apps', 'web', '.env.local'), 'utf8')).toBe('WEB_KEY=123\n');

        expect(await readFile(join(created.worktreePath, 'nested', 'team', 'app', 'local.cfg'), 'utf8')).toBe('nested app config\n');
        expect(await readFile(join(created.worktreePath, 'nested', 'local.cfg'), 'utf8')).toBe('top-level config\n');
        await expect(access(join(created.worktreePath, 'nested', 'team', 'notes.txt'))).rejects.toMatchObject({ code: 'ENOENT' });

        // Tracked file was NOT overwritten and is skipped
        expect(await readFile(join(created.worktreePath, 'tracked.txt'), 'utf8')).toBe('tracked-original\n');

        // Refused & non-ignored files were NOT copied
        await expect(access(join(created.worktreePath, '.env.symlink'))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(access(join(created.worktreePath, 'linked-dir', '.env.local'))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(access(join(created.worktreePath, 'not-ignored.txt'))).rejects.toMatchObject({ code: 'ENOENT' });

        // Structured summary returned
        expect(created.worktreeInclude).toBeDefined();
        expect(created.worktreeInclude?.copiedPaths).toEqual(['.env.local', 'apps/web/.env.local', 'nested/local.cfg', 'nested/team/app/local.cfg']);
        expect(created.worktreeInclude?.skippedPaths).toEqual(expect.arrayContaining(['tracked.txt', 'not-ignored.txt']));
        expect(created.worktreeInclude?.refusedPaths).toEqual(expect.arrayContaining([
            { path: '../outside-secret.txt', reason: 'path_traversal' },
            { path: '/etc/passwd', reason: 'outside_repo_root' },
            { path: '.env.symlink', reason: 'symlink' },
            { path: 'linked-dir/.env.local', reason: 'symlink' },
        ]));
    });

    it('incurs zero extra git calls and omits summary when .worktreeinclude is absent', async () => {
        const { root, repo } = await createRepoFixture();
        const worktreePath = join(root, 'wt-no-include');
        const invokedArgs: string[][] = [];

        const result = await runWithGitScmCommandRunner(async (input) => {
            invokedArgs.push(input.args);
            const stdout = execFileSync(input.command, input.args, {
                cwd: input.cwd,
                input: input.stdin,
                encoding: 'utf8',
                stdio: ['pipe', 'pipe', 'pipe'],
            });
            return { success: true, stdout, stderr: '', exitCode: 0 };
        }, () => runGitWorktreeAdd({
            repoRoot: repo,
            worktreePath,
            branchName: 'feat-plain',
            branchMode: 'new',
            baseRef: 'main',
        }));

        expect(result.success).toBe(true);
        expect(result.worktreeInclude).toBeUndefined();
        expect(invokedArgs).toHaveLength(1);
        expect(invokedArgs[0]?.slice(0, 2)).toEqual(['worktree', 'add']);
    });

    it('reports an incomplete ignore listing and still copies independently verified literal entries', async () => {
        const { root, repo } = await createRepoFixture();
        await writeFile(join(repo, '.env.local'), 'MODE=local\n');
        await mkdir(join(repo, 'apps', 'web'), { recursive: true });
        await writeFile(join(repo, 'apps', 'web', '.env.local'), 'MODE=web\n');
        await writeFile(join(repo, '.worktreeinclude'), '.env.local\napps/*/.env.local\n');
        const worktreePath = join(root, 'wt-incomplete-ignore-listing');
        const gitRuntime = createRealGitScmBackendRuntimeServices();

        const result = await runWithBackendRuntimeServices({
            ...gitRuntime,
            async runCommand(input) {
                if (input.args[0] === 'ls-files' && input.args.includes('--ignored')) {
                    return { success: false, stdout: '', stderr: '', exitCode: -1, outputLimitExceeded: true };
                }
                return await gitRuntime.runCommand(input);
            },
        }, () => runGitWorktreeAdd({
            repoRoot: repo,
            worktreePath,
            branchName: 'feat-incomplete-ignore-listing',
            branchMode: 'new',
            baseRef: 'main',
        }));

        expect(result).toMatchObject({
            success: true,
            worktreeInclude: {
                copiedPaths: ['.env.local'],
                skippedPaths: [],
                refusedPaths: [{ path: 'apps/*/.env.local', reason: 'copy_failed' }],
            },
        });
        expect(await readFile(join(worktreePath, '.env.local'), 'utf8')).toBe('MODE=local\n');
        await expect(access(join(worktreePath, 'apps', 'web', '.env.local'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('does not copy .worktreeinclude entries when noCheckout is true', async () => {
        const { root, repo } = await createRepoFixture();
        await writeFile(join(repo, '.env.local'), 'SECRET=1\n');
        await writeFile(join(repo, '.worktreeinclude'), '.env.local\n');
        const worktreePath = join(root, 'wt-no-checkout');

        const result = await runWithRealGitScmRuntime(() => runGitWorktreeAdd({
            repoRoot: repo,
            worktreePath,
            branchName: 'feat-no-checkout',
            branchMode: 'new',
            baseRef: 'main',
            noCheckout: true,
        }));

        expect(result.success).toBe(true);
        expect(result.worktreeInclude).toBeUndefined();
        await expect(access(join(worktreePath, '.env.local'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('SCM-02: refuses to copy files that are ignored in the source checkout but not ignored in the destination worktree baseRef', async () => {
        const { root, repo } = await createRepoFixture();

        // Create an older base branch whose .gitignore does NOT ignore .env.local
        git(repo, 'checkout', '-b', 'base-without-env-ignore', 'main');
        await writeFile(join(repo, '.gitignore'), 'apps/*/.env.local\n');
        git(repo, 'add', '.gitignore');
        git(repo, 'commit', '-m', 'remove .env.local from gitignore');

        // Return to main where .env.local IS gitignored
        git(repo, 'checkout', 'main');
        await writeFile(join(repo, '.env.local'), 'SECRET_TOKEN=do-not-expose\n');
        await mkdir(join(repo, 'apps', 'web'), { recursive: true });
        await writeFile(join(repo, 'apps', 'web', '.env.local'), 'WEB_KEY=safe-in-dest\n');
        await writeFile(join(repo, '.worktreeinclude'), '.env.local\napps/*/.env.local\n');

        const worktreePath = join(root, 'wt-old-base');
        const result = await runWithRealGitScmRuntime(() => runGitWorktreeAdd({
            repoRoot: repo,
            worktreePath,
            branchName: 'feat-from-old-base',
            branchMode: 'new',
            baseRef: 'base-without-env-ignore',
        }));

        expect(result.success).toBe(true);
        // apps/web/.env.local IS still ignored in destination -> copied
        expect(await readFile(join(worktreePath, 'apps', 'web', '.env.local'), 'utf8')).toBe('WEB_KEY=safe-in-dest\n');
        // .env.local is NOT ignored in destination -> refused and NOT copied!
        await expect(access(join(worktreePath, '.env.local'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(result.worktreeInclude?.copiedPaths).toEqual(['apps/web/.env.local']);
        expect(result.worktreeInclude?.refusedPaths).toEqual(expect.arrayContaining([
            { path: '.env.local', reason: 'not_ignored_in_destination' },
        ]));
    });

    it('reports an existing destination file as skipped even when the destination branch tracks it', async () => {
        const { root, repo } = await createRepoFixture();
        git(repo, 'checkout', '-b', 'base-with-tracked-config', 'main');
        await writeFile(join(repo, '.env.local'), 'MODE=shared\n');
        git(repo, 'add', '-f', '.env.local');
        git(repo, 'commit', '-m', 'track the shared configuration');
        git(repo, 'checkout', 'main');
        await writeFile(join(repo, '.env.local'), 'MODE=local\n');
        await writeFile(join(repo, '.worktreeinclude'), '.env.local\n');
        const worktreePath = join(root, 'wt-shared-config');

        const result = await runWithRealGitScmRuntime(() => runGitWorktreeAdd({
            repoRoot: repo,
            worktreePath,
            branchName: 'feat-with-shared-config',
            branchMode: 'new',
            baseRef: 'base-with-tracked-config',
        }));

        expect(result).toMatchObject({ success: true, worktreeInclude: {
            copiedPaths: [], skippedPaths: ['.env.local'], refusedPaths: [],
        } });
        expect(await readFile(join(worktreePath, '.env.local'), 'utf8')).toBe('MODE=shared\n');
    });

    it('finishes copying into a new worktree before a removal of it runs, so the folder stays gone', async () => {
        const { repo } = await createRepoFixture();
        await writeFile(join(repo, '.env.local'), 'MODE=local\n');
        await writeFile(join(repo, '.worktreeinclude'), '.env.local\n');
        const worktreePath = join(await realpath(repo), '.dev', 'worktree', 'removed-early');
        const context = { cwd: repo, projectKey: repo, detection: { isRepo: true, rootPath: repo, mode: '.git' as const } };
        const services = createRealGitScmBackendRuntimeServices();
        const files = services.repositoryFileSystem!;
        let removal: ReturnType<typeof gitWorktreeRemove> | undefined;

        const created = await runWithBackendRuntimeServices({ ...services, repositoryFileSystem: {
            ...files,
            async mkdir(path, options) {
                // The copy is about to write into the worktree, which Git already lists.
                if (path === worktreePath && !removal) {
                    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(worktreePath);
                    removal = gitWorktreeRemove({ context, request: { cwd: repo, worktreePath, confirmed: true, authorizationToken: 'remove-worktree' } });
                    // A removal that waits for the copy can't settle here, so give one that doesn't wait time to finish.
                    await Promise.race([removal, new Promise(resolve => setTimeout(resolve, 2_000))]);
                }
                return files.mkdir(path, options);
            },
        } }, () => gitWorktreeCreate({ context, request: { cwd: repo, displayName: 'removed-early' } }));

        expect(created).toMatchObject({ success: true, worktreeInclude: { copiedPaths: ['.env.local'] } });
        expect(await removal).toMatchObject({ success: true });
        expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(worktreePath);
        await expect(access(worktreePath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('PINE-R8: preserves a successful git worktree add when .worktreeinclude copy hits an I/O error and reports it in refusedPaths', async () => {
        const { root, repo } = await createRepoFixture();
        await writeFile(join(repo, '.env.local'), 'SECRET=1\n');
        await mkdir(join(repo, 'apps', 'web'), { recursive: true });
        await writeFile(join(repo, 'apps', 'web', '.env.local'), 'WEB_KEY=123\n');
        await writeFile(join(repo, '.worktreeinclude'), '.env.local\napps/web/.env.local\n');

        const baseFs = readRepositoryFileSystem();
        const failingFs = {
            ...baseFs,
            filePublication: baseFs.filePublication ? {
                ...baseFs.filePublication,
                async copyFileExclusive(sourcePath: string, destPath: string) {
                    if (sourcePath.endsWith(`${join(repo, '.env.local')}`)) {
                        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
                    }
                    return await baseFs.filePublication!.copyFileExclusive!(sourcePath, destPath);
                },
            } : undefined,
            async readFile(path: string) {
                if (path === join(repo, '.env.local')) {
                    throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
                }
                return await baseFs.readFile(path);
            },
        };

        const created = await runWithRealGitScmRuntime(async () => {
            const currentServices = (await import('@happier-dev/plugin-sdk/scm/backend')).readCurrentBackendRuntimeServices();
            return await runWithBackendRuntimeServices(
                { ...currentServices!, repositoryFileSystem: failingFs },
                () => gitWorktreeCreate({
                    context: {
                        cwd: repo,
                        projectKey: repo,
                        detection: { isRepo: true, rootPath: repo, mode: '.git' },
                    },
                    request: {
                        cwd: repo,
                        displayName: 'feature-copy-io-error',
                    },
                }),
            );
        });

        expect(created.success).toBe(true);
        if (!created.success) return;
        expect(await readFile(join(created.worktreePath, 'apps', 'web', '.env.local'), 'utf8')).toBe('WEB_KEY=123\n');
        expect(created.worktreeInclude?.copiedPaths).toEqual(['apps/web/.env.local']);
        expect(created.worktreeInclude?.refusedPaths).toEqual(expect.arrayContaining([
            { path: '.env.local', reason: 'copy_failed' },
        ]));
    });
});

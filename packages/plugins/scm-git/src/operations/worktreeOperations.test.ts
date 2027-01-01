import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  SCM_OPERATION_ERROR_CODES,
  type ScmWorktreeRemoveRequest,
} from '@happier-dev/plugin-sdk/scm';

import {
    createRealGitScmBackendRuntimeServices,
    runWithGitScmCommandRunner,
    runWithRealGitScmRuntime,
    type GitScmCommandRunner,
} from '../testkit/scmRuntime.test-support.js';
import { parseGitWorktreeListPorcelain } from '../worktreeListParser.js';
import { gitWorktreeCreate, gitWorktreeRemove } from './worktreeOperations.js';

const runScmCommandMock = vi.hoisted(() => vi.fn<GitScmCommandRunner>());
const mkdirMock = vi.hoisted(() => vi.fn());

vi.mock('node:fs/promises', async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    return {
        ...actual,
        mkdir: (...args: unknown[]) => mkdirMock(...args),
    };
});

describe('git worktree operations', () => {
    afterEach(() => {
        runScmCommandMock.mockReset();
        mkdirMock.mockReset();
    });

    it('refuses to create a worktree branch named HEAD before invoking Git', async () => {
        runScmCommandMock.mockResolvedValue({ success: false, stdout: '', stderr: 'not a Git repository' });
        const response = await runWithGitScmCommandRunner(runScmCommandMock, () => gitWorktreeCreate({
            context: { cwd: '/repo', projectKey: 'project', detection: { isRepo: true, rootPath: '/repo', mode: '.git' } },
            request: { cwd: '/repo', displayName: 'HEAD', baseRef: 'main' },
        }));
        expect(response).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED });
        expect(response).not.toHaveProperty('worktreePath');
        expect(runScmCommandMock).not.toHaveBeenCalled();
    });

    it('fails closed before invoking git when the base ref starts with a dash', async () => {
        const response = await runWithGitScmCommandRunner(runScmCommandMock, () => gitWorktreeCreate({
            context: {
                cwd: '/repo',
                projectKey: 'project',
                detection: { isRepo: true, rootPath: '/repo', mode: '.git' },
            },
            request: {
                cwd: '/repo',
                displayName: 'feature-auth',
                baseRef: '--bad-ref',
            },
        }));

        expect(response.success).toBe(false);
        expect(response.error).toContain('Invalid Git base ref');
        expect(response).not.toHaveProperty('worktreePath');
        expect(response).not.toHaveProperty('branchName');
        expect(runScmCommandMock).not.toHaveBeenCalled();
        expect(mkdirMock).not.toHaveBeenCalled();
    });

    it('creates a git worktree from the repository root and falls back to a suffixed name when needed', async () => {
        runScmCommandMock
            .mockResolvedValueOnce({ success: true, stdout: '.git\n', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: '/repo-linked\n', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: 'worktree /repo\0\0worktree /repo-linked\0\0', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: '/repo\n', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: 'abc123\n', stderr: '' })
            // Each attempt first lists registered worktrees, so a path Git still lists as deleted is overridden.
            .mockResolvedValueOnce({ success: true, stdout: '', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: 'abc123\n', stderr: '' })
            .mockResolvedValueOnce({ success: false, stdout: '', stderr: 'already exists' })
            .mockResolvedValueOnce({ success: true, stdout: '', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: 'abc123\n', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: '', stderr: '' })
            .mockResolvedValue({ success: true, stdout: '/repo/.dev/worktree/feature-auth-2\n', stderr: '' });
        mkdirMock.mockResolvedValue(undefined);

        const response = await runWithGitScmCommandRunner(runScmCommandMock, () => gitWorktreeCreate({
            context: {
                cwd: '/repo-linked/packages/app',
                projectKey: 'project',
                detection: { isRepo: true, rootPath: '/repo-linked', mode: '.git' },
            },
            request: {
                cwd: '/repo-linked/packages/app',
                displayName: 'feature-auth',
            },
        }));

        expect(response).toEqual({
            success: true,
            reused: false,
            worktreePath: '/repo/.dev/worktree/feature-auth-2',
            branchName: 'feature-auth-2',
            sourceRootPath: '/repo-linked',
            repositoryRootPath: '/repo',
        });
        expect(mkdirMock).toHaveBeenCalledWith('/repo/.dev/worktree', { recursive: true });
        expect(runScmCommandMock).toHaveBeenCalledWith(
            expect.objectContaining({
                command: 'git',
                cwd: '/repo',
                args: ['worktree', 'add', '-b', 'feature-auth', '--', '/repo/.dev/worktree/feature-auth', 'abc123'],
            }),
        );
        expect(runScmCommandMock).toHaveBeenCalledWith(
            expect.objectContaining({
                command: 'git',
                cwd: '/repo',
                args: ['worktree', 'add', '-b', 'feature-auth-2', '--', '/repo/.dev/worktree/feature-auth-2', 'abc123'],
            }),
        );
    });

    it('creates a new worktree directly on an existing local branch without creating a new branch', async () => {
        runScmCommandMock
            .mockResolvedValueOnce({ success: true, stdout: '.git\n', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: '/repo\n', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: 'worktree /repo\0\0', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: '', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: '', stderr: '' })
            .mockResolvedValue({ success: true, stdout: '/repo/.dev/worktree/feature/auth\n', stderr: '' });
        mkdirMock.mockResolvedValue(undefined);

        const response = await runWithGitScmCommandRunner(runScmCommandMock, () => gitWorktreeCreate({
            context: {
                cwd: '/repo/packages/app',
                projectKey: 'project',
                detection: { isRepo: true, rootPath: '/repo', mode: '.git' },
            },
            request: {
                cwd: '/repo/packages/app',
                displayName: 'feature/auth',
                branchMode: 'existing',
            },
        }));

        expect(response).toEqual({
            success: true,
            reused: false,
            worktreePath: '/repo/.dev/worktree/feature/auth',
            branchName: 'feature/auth',
            sourceRootPath: '/repo',
            repositoryRootPath: '/repo',
        });
        expect(mkdirMock).toHaveBeenCalledWith('/repo/.dev/worktree/feature', { recursive: true });
        expect(runScmCommandMock).toHaveBeenCalledWith(
            expect.objectContaining({
                command: 'git',
                cwd: '/repo',
                args: ['worktree', 'add', '--', '/repo/.dev/worktree/feature/auth', 'feature/auth'],
            }),
        );
    });

    it.each([
        { present: 'both branches', branches: ['feature/my--branch', 'feature/my-branch'] },
        { present: 'only the exact branch', branches: ['feature/my--branch'] },
    ])('opens the exact existing branch with $present', async ({ branches }) => {
        const repo = mkdtempSync(join(tmpdir(), 'happier-exact-existing-branch-'));
        const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
        try {
            git(repo, ['init', '-b', 'main']);
            git(repo, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'base']);
            for (const branch of branches) git(repo, ['branch', branch]);
            const response = await runWithRealGitScmRuntime(() => gitWorktreeCreate({
                context: { cwd: repo, projectKey: 'project', detection: { isRepo: true, rootPath: repo, mode: '.git' } },
                request: { cwd: repo, displayName: 'feature/my--branch', branchMode: 'existing' },
            }));
            expect(response).toMatchObject({ success: true, branchName: 'feature/my--branch' });
            if (!response.success || !response.worktreePath) throw new Error('expected a worktree');
            expect(git(response.worktreePath, ['symbolic-ref', '--short', 'HEAD'])).toBe('feature/my--branch');
        } finally {
            rmSync(repo, { recursive: true, force: true });
        }
    });

    it('creates a checkout at the shared root with the linked source’s include files and tip', async () => {
        const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'happier-linked-worktree-include-')));
        const repo = join(fixture, 'main');
        const source = join(fixture, 'linked');
        const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

        try {
            mkdirSync(repo);
            git(repo, 'init', '-b', 'main');
            writeFileSync(join(repo, '.gitignore'), '*.local\n.worktreeinclude\n');
            git(repo, 'add', '.gitignore');
            git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'base');
            git(repo, 'worktree', 'add', '-b', 'source', source);
            git(source, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'linked tip');
            writeFileSync(join(repo, '.worktreeinclude'), 'main.local\n');
            writeFileSync(join(repo, 'main.local'), 'main config');
            writeFileSync(join(source, '.worktreeinclude'), 'linked.local\n');
            writeFileSync(join(source, 'linked.local'), 'linked config');

            const response = await runWithRealGitScmRuntime(() => gitWorktreeCreate({
                context: { cwd: source, projectKey: 'project', detection: { isRepo: true, rootPath: source, mode: '.git' } },
                request: { cwd: source, displayName: 'new-checkout' },
            }));
            const target = join(repo, '.dev', 'worktree', 'new-checkout');

            expect(response).toMatchObject({
                success: true,
                sourceRootPath: source,
                repositoryRootPath: repo,
                worktreePath: target,
                worktreeInclude: { copiedPaths: ['linked.local'] },
            });
            expect(git(target, 'rev-parse', 'HEAD')).toBe(git(source, 'rev-parse', 'HEAD'));
            expect(readFileSync(join(target, 'linked.local'), 'utf8')).toBe('linked config');
            expect(existsSync(join(target, 'main.local'))).toBe(false);
        } finally {
            rmSync(fixture, { recursive: true, force: true });
        }
    });

    it.each([
        ['session-work', null],
        ['release', 'origin/release'],
    ])('starts %s from a remote branch without sending its work to another branch', async (displayName, upstream) => {
        const repo = realpathSync(mkdtempSync(join(tmpdir(), 'happier-worktree-base-')));
        const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
        try {
            git(repo, 'init', '-b', 'main');
            git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'base');
            git(repo, 'remote', 'add', 'origin', repo);
            git(repo, 'update-ref', 'refs/remotes/origin/release', 'HEAD');
            const response = await runWithRealGitScmRuntime(() => gitWorktreeCreate({
                context: { cwd: repo, projectKey: 'project', detection: { isRepo: true, rootPath: repo, mode: '.git' } },
                request: { cwd: repo, displayName, baseRef: 'origin/release' },
            }));
            expect(response).toMatchObject({ success: true, branchName: displayName });
            expect(git(repo, 'for-each-ref', '--format=%(upstream:short)', `refs/heads/${displayName}`) || null).toBe(upstream);
        } finally {
            rmSync(repo, { recursive: true, force: true });
        }
    });

    it.each(['fresh', 'offline', 'cancelled'] as const)('creates from the remote base with a %s fetch', async (scenario) => {
        const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'happier-worktree-fresh-base-')));
        const remote = join(fixture, 'remote.git');
        const publisher = join(fixture, 'publisher');
        const repo = join(fixture, 'checkout');
        const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
        try {
            git(fixture, 'init', '--bare', '-b', 'main', remote);
            git(fixture, 'init', '-b', 'main', publisher);
            git(publisher, 'config', 'user.name', 'Fixture');
            git(publisher, 'config', 'user.email', 'fixture@example.invalid');
            git(publisher, 'commit', '--allow-empty', '-m', 'cached tip');
            git(publisher, 'push', remote, 'main', 'HEAD:refs/heads/release/next');
            git(fixture, 'clone', remote, repo);
            const cached = git(repo, 'rev-parse', 'origin/release/next');
            git(publisher, 'commit', '--allow-empty', '-m', 'new remote tip');
            const fresh = git(publisher, 'rev-parse', 'HEAD');
            git(publisher, 'push', remote, 'main', 'HEAD:refs/heads/release/next');
            if (scenario === 'offline') git(repo, 'remote', 'set-url', 'origin', join(fixture, 'unreachable.git'));

            const controller = new AbortController();
            const create = () => gitWorktreeCreate({
                context: { cwd: repo, projectKey: 'project', detection: { isRepo: true, rootPath: repo, mode: '.git' } },
                request: { cwd: repo, displayName: 'fresh-topic', baseRef: 'origin/release/next' },
                signal: controller.signal,
            });
            if (scenario === 'cancelled') {
                const realRunner = createRealGitScmBackendRuntimeServices().runCommand;
                const response = await runWithGitScmCommandRunner(async (input) => {
                    if (input.args[0] !== 'fetch') return realRunner!(input);
                    // Stall only the network process, then cancel while it is in flight.
                    if (!input.signal) throw new Error('Fetch did not receive the operation signal');
                    const stopped = new Promise<never>((_, reject) => {
                        input.signal?.addEventListener('abort', () => reject(input.signal?.reason), { once: true });
                    });
                    controller.abort(new Error('Worktree creation cancelled'));
                    return stopped;
                }, create);
                expect(response).toMatchObject({ success: false, error: 'Worktree creation cancelled' });
                expect(git(repo, 'for-each-ref', '--format=%(refname)', 'refs/heads/fresh-topic')).toBe('');
                return;
            }
            const response = await runWithRealGitScmRuntime(create);
            if (!response.success) throw new Error(response.error);
            expect(git(response.worktreePath, 'rev-parse', 'HEAD')).toBe(scenario === 'fresh' ? fresh : cached);
            expect(git(repo, 'rev-parse', 'origin/main')).toBe(cached);
        } finally {
            rmSync(fixture, { recursive: true, force: true });
        }
    });

    it('rejoins the already materialized worktree for an existing branch on retry', async () => {
        const existingWorktreePath = mkdtempSync(join(tmpdir(), 'happier-existing-worktree-'));
        runScmCommandMock
            .mockResolvedValueOnce({ success: true, stdout: '.git\n', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: '/repo\n', stderr: '' })
            .mockResolvedValueOnce({ success: true, stdout: 'worktree /repo\0\0', stderr: '' })
            .mockResolvedValueOnce({
                success: true,
                stdout: [
                    `worktree ${existingWorktreePath}`,
                    'HEAD abc123',
                    'branch refs/heads/feature/auth',
                    '',
                ].join('\n'),
                stderr: '',
            });

        const response = await runWithGitScmCommandRunner(runScmCommandMock, () => gitWorktreeCreate({
            context: {
                cwd: '/repo',
                projectKey: 'project',
                detection: { isRepo: true, rootPath: '/repo', mode: '.git' },
            },
            request: {
                cwd: '/repo',
                displayName: 'feature/auth',
                branchMode: 'existing',
            },
        }));
        rmSync(existingWorktreePath, { recursive: true, force: true });

        expect(response).toEqual({
            success: true,
            reused: true,
            worktreePath: existingWorktreePath,
            branchName: 'feature/auth',
            sourceRootPath: '/repo',
            repositoryRootPath: '/repo',
        });
        expect(runScmCommandMock).toHaveBeenNthCalledWith(
            4,
            expect.objectContaining({
                command: 'git',
                cwd: '/repo',
                args: ['worktree', 'list', '--porcelain'],
            }),
        );
        expect(mkdirMock).not.toHaveBeenCalled();
    });

    it.skipIf(process.platform === 'win32').each([
        { selected: 'topic ', neighbour: 'topic' },
        { selected: 'topic', neighbour: 'topic ' },
        { selected: ' leading', neighbour: 'leading' },
        { selected: 'line\n', neighbour: 'line' },
    ])('removes only the selected Git worktree ($selected)', async ({ selected, neighbour }) => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'git-exact-worktree-')));
        const checkout = join(root, selected);
        const sibling = join(root, neighbour);
        const marker = join(sibling, 'ignored.txt');
        const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
        const listWorktrees = () => parseGitWorktreeListPorcelain({
            worktreesOutput: git('worktree', 'list', '--porcelain', '-z'),
            currentWorktreePath: root,
        });

        try {
            git('init');
            writeFileSync(join(root, '.gitignore'), 'ignored.txt\n');
            git('add', '.gitignore');
            git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
            git('worktree', 'add', '--detach', '--', checkout, 'HEAD');
            git('worktree', 'add', '--detach', '--', sibling, 'HEAD');
            writeFileSync(marker, 'keep');
            expect(git('-C', sibling, 'check-ignore', 'ignored.txt')).toBe('ignored.txt\n');

            const listed = listWorktrees();
            const row = listed.find(entry => entry.path === checkout);
            if (!row) throw new Error('Expected the selected checkout in Git worktree list');
            expect.soft(listed.filter(entry => entry.id === row.id).map(entry => entry.path)).toEqual([checkout]);

            const result = await runWithRealGitScmRuntime(() => gitWorktreeRemove({
                context: { cwd: root, projectKey: root, detection: { isRepo: true, rootPath: root, mode: '.git' } },
                request: { cwd: root, worktreePath: row.path, confirmed: true, authorizationToken: 'remove-worktree' },
            }));

            expect.soft(result).toMatchObject({ success: true });
            expect.soft(existsSync(marker)).toBe(true);
            expect.soft(existsSync(checkout)).toBe(false);
            expect(listWorktrees().map(entry => entry.path)).toContain(sibling);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('supplies retained Git physical identity for an explicitly removed checkout that disappeared externally', async () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'git-missing-removal-')));
        const repository = join(root, 'repository');
        const physicalParent = join(root, 'physical');
        const aliasParent = join(root, 'alias');
        mkdirSync(repository);
        mkdirSync(physicalParent);
        symlinkSync(physicalParent, aliasParent, process.platform === 'win32' ? 'junction' : 'dir');
        const git = (...args: string[]) => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' });
        try {
            git('init');
            git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'fixture');
            git('worktree', 'add', '--detach', join(aliasParent, 'checkout'), 'HEAD');
            const physicalRootPath = realpathSync(join(aliasParent, 'checkout'));
            rmSync(physicalRootPath, { recursive: true });
            let captured: unknown;
            const result = await runWithRealGitScmRuntime(() => gitWorktreeRemove({ context: {
                cwd: repository, projectKey: repository,
                detection: { isRepo: true, rootPath: repository, mode: '.git' },
                beforeFilesystemMutation: async (...args: unknown[]) => { captured = args[0]; },
            }, request: { cwd: repository, worktreePath: physicalRootPath,
                confirmed: true, authorizationToken: 'remove-worktree' } }));
            expect(result).toMatchObject({ success: true });
            expect(captured).toEqual({ physicalRootPath, alreadyAbsent: true });
            expect(git('worktree', 'list', '--porcelain', '-z')).not.toContain(physicalRootPath);
            expect(git('rev-parse', '--show-toplevel').trim()).toBe(repository);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('reports the registered checkout removed when an alias still exists after Git removal', async () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'git-alias-removal-')));
        const checkout = join(root, 'checkout');
        const alias = join(root, 'alias');
        const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
        try {
            git('init');
            git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'fixture');
            git('worktree', 'add', '--detach', checkout, 'HEAD');
            symlinkSync(checkout, alias, process.platform === 'win32' ? 'junction' : 'dir');
            let prepared = false;
            const result = await runWithRealGitScmRuntime(() => gitWorktreeRemove({ context: {
                cwd: root, projectKey: root, detection: { isRepo: true, rootPath: root, mode: '.git' },
                beforeFilesystemMutation: async () => { prepared = existsSync(checkout); },
            }, request: { cwd: root, worktreePath: alias, confirmed: true, authorizationToken: 'remove-worktree' } }));
            expect(prepared).toBe(true);
            expect(existsSync(checkout)).toBe(false);
            expect(lstatSync(alias).isSymbolicLink()).toBe(true);
            expect(result).toMatchObject({ success: true });
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('rejects worktree removal without explicit authorization before invoking git', async () => {
        runScmCommandMock.mockResolvedValue({ success: true, stdout: '', stderr: '' });
        // This models a malformed RPC payload reaching the backend despite schema validation.
        const unauthorizedRequest = {
            cwd: '/repo',
            worktreePath: '/repo/.dev/worktree/feature-auth',
        } as unknown as ScmWorktreeRemoveRequest;

        const response = await runWithGitScmCommandRunner(runScmCommandMock, () => gitWorktreeRemove({
            context: {
                cwd: '/repo',
                projectKey: 'project',
                detection: { isRepo: true, rootPath: '/repo', mode: '.git' },
            },
            request: unauthorizedRequest,
        }));

        expect(response.success).toBe(false);
        expect(response.errorCode).toBe(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST);
        expect(response.error).toContain('authorization');
        expect(runScmCommandMock).not.toHaveBeenCalled();
    });
});

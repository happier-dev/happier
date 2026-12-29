import { execFile as execFileCallback } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { runWithBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createRealGitScmBackendRuntimeServices, runWithRealGitScmRuntime } from '../testkit/scmRuntime.test-support.js';
import { adoptReplacedGitRepository } from './adoptReplacedGitRepository.js';

const execFile = promisify(execFileCallback);
const IDENTITY = ['-c', 'user.email=test@example.com', '-c', 'user.name=Happier Test'] as const;

let root: string;
let source: string;
let target: string;
let setAside: string;

async function git(cwd: string, ...args: string[]): Promise<string> {
    return (await execFile('git', [...IDENTITY, ...args], { cwd })).stdout.trimEnd();
}

async function write(cwd: string, files: Readonly<Record<string, string>>): Promise<void> {
    for (const [path, contents] of Object.entries(files)) {
        await mkdir(dirname(join(cwd, path)), { recursive: true });
        await writeFile(join(cwd, path), contents);
    }
}

async function commit(cwd: string, message: string, files: Readonly<Record<string, string>>): Promise<string> {
    await write(cwd, files);
    await git(cwd, 'add', '-f', ...Object.keys(files));
    await git(cwd, 'commit', '-qm', message);
    return await git(cwd, 'rev-parse', 'HEAD');
}

const present = async (path: string): Promise<boolean> => await lstat(path).then(() => true, () => false);

/** The folder the copy left: the source's files, and a repository that knows only the source's HEAD. */
async function replaceTargetWithCopy(options: Readonly<{ withRepository?: boolean }> = {}): Promise<void> {
    await rename(target, setAside);
    await cp(source, target, { recursive: true, filter: path => path !== join(source, '.git') });
    if (options.withRepository === false) return;
    const branch = await git(source, 'symbolic-ref', '--short', 'HEAD');
    await git(target, 'init', '-q');
    await git(target, 'fetch', '-q', '--no-write-fetch-head', source, 'HEAD');
    await git(target, 'update-ref', `refs/heads/${branch}`, await git(source, 'rev-parse', 'HEAD'));
    await git(target, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`);
    await git(target, 'reset', '-q', '--mixed');
}

const adoptReplacedCheckout = () => adoptReplacedGitRepository({ targetPath: target, previousTargetPath: setAside });
const adopt = () => runWithRealGitScmRuntime(adoptReplacedCheckout);

describe('adoptReplacedGitRepository', { timeout: 30_000 }, () => {
    beforeEach(async () => {
        root = await realpath(await mkdtemp(join(tmpdir(), 'git-adopt-replaced-')));
        source = join(root, 'source');
        target = join(root, 'target');
        setAside = join(root, '.set-aside');
        await mkdir(source);
        await git(source, 'init', '-q', '-b', 'main');
        await commit(source, 'initial', { 'README.md': 'one\n', 'old/removed.txt': 'removed later\n', 'local.cfg': 'default\n', '.gitignore': '.env\n' });
    });
    afterEach(async () => { await rm(root, { recursive: true, force: true }); });

    it('keeps commits, stashes and remotes that exist only in the replaced repository under the copied HEAD', async () => {
        await git(root, 'clone', '-q', source, target);
        const onlyHere = await commit(target, 'only here', { 'mine.txt': 'mine\n' });
        await write(target, { 'README.md': 'stashed\n' });
        await git(target, 'stash', '-q');
        const stash = await git(target, 'rev-parse', 'refs/stash');
        const copiedHead = await commit(source, 'newer', { 'README.md': 'two\n' });
        await write(source, { 'README.md': 'uncommitted\n' });
        await replaceTargetWithCopy();

        await adopt();

        expect(await git(target, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
        expect(await git(target, 'rev-parse', 'HEAD')).toBe(copiedHead);
        expect(await git(target, 'rev-parse', `main-before-copy-${onlyHere.slice(0, 7)}`)).toBe(onlyHere);
        expect(await git(target, 'rev-parse', 'stash@{0}')).toBe(stash);
        expect(await git(target, 'remote', 'get-url', 'origin')).toBe(source);
        expect(await git(target, 'status', '--porcelain')).toBe(' M README.md');
        expect(await present(join(setAside, '.git'))).toBe(false);
        expect(await present(join(target, '.git', 'happier-copied-repository'))).toBe(false);
    });

    it('adds no branch for a commit another ref already holds', async () => {
        await commit(source, 'second', { 'README.md': 'two\n' });
        await git(root, 'clone', '-q', source, target);
        await git(source, 'reset', '-q', '--hard', 'HEAD~1');
        await replaceTargetWithCopy();

        await adopt();

        expect(await git(target, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')).toBe('main');
    });

    it('gives a commit without a branch one of its own', async () => {
        await git(root, 'clone', '-q', source, target);
        await git(target, 'checkout', '-q', '--detach');
        const onlyHere = await commit(target, 'detached', { 'mine.txt': 'mine\n' });
        await replaceTargetWithCopy();

        await adopt();

        expect(await git(target, 'rev-parse', `before-copy-${onlyHere.slice(0, 7)}`)).toBe(onlyHere);
    });

    it('takes only unchanged tracked files out of the replaced folder', async () => {
        await git(root, 'clone', '-q', source, target);
        await commit(target, 'names', { 'a b/ü.txt': 'tracked\n', 'dir/kept.txt': 'tracked\n', 'dir/unchanged.txt': 'tracked\n' });
        await git(target, 'update-index', '--skip-worktree', 'local.cfg');
        await write(target, { 'local.cfg': 'my secret\n', '.env': 'SECRET=1\n', 'dir/kept.txt': 'changed\n', 'notes/new.txt': 'new\n', 'staged.txt': 'staged\n' });
        await git(target, 'add', 'staged.txt');
        await replaceTargetWithCopy();

        await adopt();

        for (const path of ['README.md', 'old', 'a b', 'dir/unchanged.txt']) expect(await present(join(setAside, path)), path).toBe(false);
        expect(await readFile(join(setAside, 'local.cfg'), 'utf8')).toBe('my secret\n');
        expect(await readFile(join(setAside, 'dir/kept.txt'), 'utf8')).toBe('changed\n');
        for (const path of ['.env', 'notes/new.txt', 'staged.txt']) expect(await present(join(setAside, path)), path).toBe(true);
    });

    it.each(['a repository', 'a linked checkout', 'a repository without commits'] as const)('keeps a staged version that neither HEAD nor the file holds in %s', async (kind) => {
        const repository = join(root, 'repository');
        if (kind === 'a repository without commits') await git(root, 'init', '-q', '-b', 'main', target);
        else await git(root, 'clone', '-q', source, kind === 'a repository' ? target : repository);
        if (kind === 'a linked checkout') await git(repository, 'worktree', 'add', '-q', '-b', 'other', target);
        await write(target, { 'README.md': 'staged version\n' });
        await git(target, 'add', 'README.md');
        await write(target, { 'README.md': 'edited afterwards\n' });
        await commit(source, 'newer', { 'README.md': 'two\n' });
        await replaceTargetWithCopy();

        await adopt();

        const kept = (await git(target, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/before-copy-*')).split('\n');
        expect(kept).toHaveLength(1);
        expect(await git(target, 'show', `${kept[0]}:README.md`)).toBe('staged version');
        expect(await readFile(join(setAside, 'README.md'), 'utf8')).toBe('edited afterwards\n');
        expect(await readFile(join(target, 'README.md'), 'utf8')).toBe('two\n');
        expect(await git(target, 'status', '--porcelain')).toBe('');
    });

    it('keeps an unfinished merge: what was resolved, what was not, and the other side', async () => {
        await git(root, 'clone', '-q', source, target);
        await git(target, 'checkout', '-q', '-b', 'theirs');
        const theirs = await commit(target, 'theirs', { 'README.md': 'theirs\n', 'local.cfg': 'theirs\n' });
        await git(target, 'checkout', '-q', 'main');
        await commit(target, 'ours', { 'README.md': 'ours\n', 'local.cfg': 'ours\n' });
        await git(target, 'merge', '-q', '--no-edit', 'theirs').catch(() => undefined);
        await git(target, 'branch', '-q', '-D', 'theirs');
        await write(target, { 'README.md': 'resolved\n' });
        await git(target, 'add', 'README.md');
        await write(target, { 'README.md': 'edited afterwards\n' });
        await replaceTargetWithCopy();

        await adopt();

        const kept = await git(target, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/before-copy-*');
        expect(await git(target, 'show', `${kept}:README.md`)).toBe('resolved');
        expect(await git(target, 'show', `${kept}:local.cfg`)).toContain('<<<<<<<');
        expect(await git(target, 'rev-parse', `${kept}^2`)).toBe(theirs);
        expect(await git(target, 'status', '--porcelain')).toBe('');
    });

    it('keeps an unfinished merge outside a sparse checkout and in a submodule that is not checked out', async () => {
        const pointers = [await commit(source, 'newer', { 'README.md': 'two\n' }), await commit(source, 'newest', { 'README.md': 'three\n' })];
        const point = async (revision: string) => { await git(target, 'update-index', '--add', '--cacheinfo', `160000,${revision},module`); };
        await git(root, 'clone', '-q', source, target);
        await point(await git(source, 'rev-parse', 'HEAD~2'));
        await commit(target, 'both', { 'outside/file.txt': 'base\n', 'inside/file.txt': 'base\n' });
        await mkdir(join(target, 'module'));
        await git(target, 'checkout', '-q', '-b', 'theirs');
        await point(pointers[0]!);
        const theirs = await commit(target, 'theirs', { 'outside/file.txt': 'theirs\n' });
        await git(target, 'checkout', '-q', 'main');
        await point(pointers[1]!);
        await commit(target, 'ours', { 'outside/file.txt': 'ours\n' });
        await git(target, 'sparse-checkout', 'set', '--cone', 'inside');
        await git(target, 'merge', '-q', '--no-edit', 'theirs').catch(() => undefined);
        expect(await git(target, 'diff', '--name-only', '--diff-filter=U')).toBe('module\noutside/file.txt');
        await replaceTargetWithCopy();

        await adopt();

        const kept = await git(target, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/before-copy-*');
        expect(await git(target, 'show', `${kept}:outside/file.txt`)).toContain('<<<<<<<');
        expect(await git(target, 'rev-parse', `${kept}:module`)).toBe(pointers[1]);
        expect(await git(target, 'rev-parse', `${kept}^2`)).toBe(theirs);
    });

    it('keeps what is staged where it was when the copy brought no repository', async () => {
        await git(root, 'clone', '-q', source, target);
        await write(target, { 'README.md': 'staged version\n' });
        await git(target, 'add', 'README.md');
        await write(target, { 'README.md': 'edited afterwards\n' });
        await replaceTargetWithCopy({ withRepository: false });

        await adopt();

        expect(await git(target, 'show', ':README.md')).toBe('staged version');
        expect(await readFile(join(setAside, 'README.md'), 'utf8')).toBe('edited afterwards\n');
    });

    it('returns the whole repository and leaves every file when the copy brought no repository', async () => {
        await git(root, 'clone', '-q', source, target);
        const head = await commit(target, 'only here', { 'mine.txt': 'mine\n' });
        await replaceTargetWithCopy({ withRepository: false });

        await adopt();

        expect(await git(target, 'rev-parse', 'HEAD')).toBe(head);
        expect(await present(join(setAside, 'mine.txt'))).toBe(true);
    });

    it('keeps a linked checkout linked and never moves a branch another checkout has open', async () => {
        await git(source, 'branch', '-m', 'main', 'feature');
        const repository = join(root, 'repository');
        await git(root, 'clone', '-q', source, repository);
        await git(repository, 'worktree', 'add', '-q', '-b', 'other', target);
        const before = await git(repository, 'rev-parse', 'feature');
        const copiedHead = await commit(source, 'newer', { 'README.md': 'two\n' });
        await replaceTargetWithCopy();

        await adopt();

        expect(await git(target, 'rev-parse', '--git-common-dir')).toBe(join(repository, '.git'));
        expect(await git(target, 'rev-parse', 'HEAD')).toBe(copiedHead);
        expect(await git(target, 'symbolic-ref', '--short', 'HEAD')).toBe(`feature-${copiedHead.slice(0, 7)}`);
        expect(await git(repository, 'rev-parse', 'feature')).toBe(before);
        expect(await git(repository, 'status', '--porcelain')).toBe('');
        expect(await git(repository, 'worktree', 'list', '--porcelain')).toContain(`worktree ${target}\n`);
    });

    it('retries a linked checkout takeover without exposing its Git pointer to a short write', async () => {
        const repository = join(root, 'repository');
        await git(root, 'clone', '-q', source, repository);
        await git(repository, 'worktree', 'add', '-q', '-b', 'other', target);
        const oldHead = await commit(target, 'previous checkout', { 'only-here.txt': 'committed\n' });
        await write(target, { 'README.md': 'staged version\n' });
        await git(target, 'add', 'README.md');
        await write(target, { 'README.md': 'edited afterwards\n' });
        const adminPath = await git(target, 'rev-parse', '--absolute-git-dir');
        const copiedHead = await commit(source, 'newer', { 'README.md': 'copied\n' });
        await replaceTargetWithCopy();

        // Git cannot reset the index after updating the ref, as with a lock left by a dead Git process.
        const indexLock = join(adminPath, 'index.lock');
        await writeFile(indexLock, '');
        await expect(adopt()).rejects.toThrow('index.lock');
        expect(await git(target, 'rev-parse', 'HEAD')).toBe(copiedHead);
        expect(await readFile(join(setAside, 'README.md'), 'utf8')).toBe('edited afterwards\n');
        await rm(indexLock);

        const runtime = createRealGitScmBackendRuntimeServices();
        const files = runtime.repositoryFileSystem!;
        // A filesystem can truncate a file and fail partway through writing it.
        await runWithBackendRuntimeServices({
            ...runtime,
            repositoryFileSystem: {
                ...files,
                async writeFile(path, contents) {
                    if (path !== join(target, '.git')) return files.writeFile(path, contents);
                    await files.writeFile(path, Buffer.from('gitdir: '));
                    throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
                },
            },
        }, adoptReplacedCheckout);
        await adopt();

        expect(await git(target, 'rev-parse', '--git-common-dir')).toBe(join(repository, '.git'));
        expect(await git(target, 'rev-parse', 'HEAD')).toBe(copiedHead);
        expect(await git(target, 'show', `${oldHead}:only-here.txt`)).toBe('committed');
        const kept = (await git(target, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/before-copy-*')).split('\n');
        const stagedVersions = await Promise.all(kept.map(ref => git(target, 'show', `${ref}:README.md`)));
        expect(stagedVersions).toContain('staged version');
        expect(await readFile(join(setAside, 'README.md'), 'utf8')).toBe('edited afterwards\n');
    });

    it('leaves both folders usable and removes nothing when the replaced repository is locked', async () => {
        await git(root, 'clone', '-q', source, target);
        const onlyHere = await commit(target, 'only here', { 'mine.txt': 'mine\n' });
        await replaceTargetWithCopy();
        await writeFile(join(setAside, '.git', 'index.lock'), '');

        await expect(adopt()).rejects.toThrow();

        expect(await git(target, 'status', '--porcelain')).toBe('');
        expect(await present(join(setAside, 'mine.txt'))).toBe(true);
        await rm(join(setAside, '.git', 'index.lock'));
        await adopt();
        expect(await git(target, 'rev-parse', `main-before-copy-${onlyHere.slice(0, 7)}`)).toBe(onlyHere);
    });
});

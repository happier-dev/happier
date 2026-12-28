import { dirname, join } from 'node:path';

import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { inspectGitCheckoutIdentity, isGitLinkedWorktreeIdentity, type GitCheckoutIdentity } from '../checkoutIdentity.js';
import { readRepositoryFileSystem } from '../repositoryFileSystem.js';
import { getScmCommandIndeterminateErrorCode, runScmCommand } from '../runtime.js';
import { repairGitWorktreeAdminReference } from './repairGitWorktreeAdminReference.js';

/** Where the copied repository waits inside the kept one while both change places. */
const COPIED_REPOSITORY_NAME = 'happier-copied-repository';
const REMOVAL_BATCH_SIZE = 64;

async function runGit(cwd: string, args: readonly string[]) {
    return await runScmCommand({ bin: 'git', cwd, args: [...args], timeoutMs: 300_000, env: buildScmNonInteractiveEnv() });
}

async function runGitOrThrow(cwd: string, args: readonly string[]): Promise<string> {
    const result = await runGit(cwd, args);
    if (!result.success) throw new Error((result.stderr || result.stdout || `git ${args[0]} failed`).trim());
    return result.stdout;
}

/** Null only for a completed "no" from Git; a command that never answered is a failure. */
async function readGitValue(cwd: string, args: readonly string[]): Promise<string | null> {
    const result = await runGit(cwd, args);
    if (result.success) return result.stdout.trim() || null;
    if (getScmCommandIndeterminateErrorCode(result)) throw new Error(`git ${args[0]} did not finish`);
    return null;
}

async function lstatOrNull(path: string) {
    return await readRepositoryFileSystem().lstat(path).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    });
}

/** Tracked files that equal HEAD. Files Git was told not to compare are never among them. */
async function readUnchangedTrackedPaths(cwd: string): Promise<readonly string[]> {
    const [listed, changed] = await Promise.all([
        runGitOrThrow(cwd, ['ls-files', '-v', '-s', '-z']),
        runGitOrThrow(cwd, ['--no-optional-locks', 'status', '--porcelain=v1', '--no-renames', '--untracked-files=no', '-z']),
    ]);
    const changedPaths = new Set(changed.split('\0').filter(Boolean).map(record => record.slice(3)));
    return listed.split('\0').flatMap((record) => {
        const match = /^H (100644|100755|120000) [0-9a-f]+ 0\t(.+)$/su.exec(record);
        return match && !changedPaths.has(match[2]!) ? [match[2]!] : [];
    });
}

/** Keeps a commit reachable under its own branch when neither the copied HEAD nor another ref holds it; a stash is dropped too easily to count. */
async function keepCommitReachable(input: Readonly<{
    cwd: string;
    revision: string;
    copiedHead: string | null;
    movedRef: string | null;
    branchPrefix: string;
}>): Promise<void> {
    if (input.copiedHead && (await runGit(input.cwd, ['merge-base', '--is-ancestor', input.revision, input.copiedHead])).success) return;
    const holders = (await runGitOrThrow(input.cwd, ['for-each-ref', `--contains=${input.revision}`, '--format=%(refname)']))
        .split('\n').filter(ref => ref && ref !== input.movedRef && ref !== 'refs/stash');
    if (holders.length > 0) return;
    await runGitOrThrow(input.cwd, ['update-ref', `refs/heads/${input.branchPrefix}-${input.revision.slice(0, 7)}`, input.revision]);
}

/** What was staged leaves with the kept index and may differ from both HEAD and the set-aside file. */
async function keepStagedFilesReachable(cwd: string, headRevision: string | null, copiedHead: string): Promise<void> {
    if ((await runGit(cwd, ['diff', '--cached', '--quiet', '--no-ext-diff', '--ignore-submodules=none'])).success) return;
    // An unfinished merge is kept as it stands: what was resolved, and the files that still hold conflict markers.
    const unmerged = new Map((await runGitOrThrow(cwd, ['ls-files', '--unmerged', '-z'])).split('\0').filter(Boolean)
        .map(record => [record.slice(record.indexOf('\t') + 1), record.startsWith('160000 ')] as const));
    const paths = [...unmerged.keys()];
    for (let index = 0; index < paths.length; index += REMOVAL_BATCH_SIZE) {
        const batch = paths.slice(index, index + REMOVAL_BATCH_SIZE);
        // A submodule has no file content here: this side's pointer stays, the merged commit holds the other.
        const submodules = batch.filter(path => unmerged.get(path));
        const contents = batch.filter(path => !unmerged.get(path));
        if (submodules.length > 0) await runGitOrThrow(cwd, ['--literal-pathspecs', 'reset', '--quiet', '--', ...submodules]);
        if (contents.length > 0) await runGitOrThrow(cwd, ['update-index', '--add', '--remove', '--', ...contents]);
    }
    const mergedRevision = await readGitValue(cwd, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD^{commit}']);
    const parents = [headRevision, mergedRevision].flatMap(revision => revision ? ['-p', revision] : []);
    const tree = (await runGitOrThrow(cwd, ['write-tree'])).trim();
    const revision = (await runGitOrThrow(cwd, ['-c', 'user.name=Happier', '-c', 'user.email=checkpoint@happier.dev',
        'commit-tree', tree, ...parents, '-m', 'Staged files before a copy replaced this folder'])).trim();
    await keepCommitReachable({ cwd, revision, copiedHead, movedRef: null, branchPrefix: 'before-copy' });
}

async function moveKeptRepositoryToCopiedHead(input: Readonly<{
    targetPath: string;
    previousTargetPath: string;
    previousIdentity: GitCheckoutIdentity;
}>): Promise<void> {
    const cwd = input.previousTargetPath;
    const copiedBranch = (await readGitValue(input.targetPath, ['symbolic-ref', '--quiet', 'HEAD']))?.replace(/^refs\/heads\//u, '') ?? null;
    const copiedHead = await readGitValue(input.targetPath, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    if (copiedHead && !(await runGit(cwd, ['cat-file', '-e', `${copiedHead}^{commit}`])).success) {
        await runGitOrThrow(cwd, ['fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--quiet', input.targetPath, 'HEAD']);
    }

    if (copiedHead) await keepStagedFilesReachable(cwd, input.previousIdentity.headRevision, copiedHead);
    if (input.previousIdentity.headRevision && !input.previousIdentity.branchName) {
        await keepCommitReachable({ cwd, revision: input.previousIdentity.headRevision, copiedHead, movedRef: null, branchPrefix: 'before-copy' });
    }
    if (!copiedBranch) {
        if (!copiedHead) throw new Error('The copied Git repository has no readable HEAD');
        await runGitOrThrow(cwd, ['update-ref', '--no-deref', 'HEAD', copiedHead]);
    } else {
        const [branchRevision = '', checkoutPath = ''] = (await runGitOrThrow(cwd, [
            'for-each-ref', '--format=%(objectname)%00%(worktreepath)', `refs/heads/${copiedBranch}`,
        ])).split('\n')[0]!.split('\0');
        const checkedOutElsewhere = checkoutPath !== '' && input.previousIdentity.branchName !== copiedBranch;
        // Another checkout of this repository has that branch open: moving it would change files nobody copied.
        const branch = checkedOutElsewhere && copiedHead ? `${copiedBranch}-${copiedHead.slice(0, 7)}` : copiedBranch;
        if (copiedHead) {
            if (branchRevision && branch === copiedBranch) {
                await keepCommitReachable({ cwd, revision: branchRevision, copiedHead,
                    movedRef: `refs/heads/${copiedBranch}`, branchPrefix: `${copiedBranch}-before-copy` });
            }
            await runGitOrThrow(cwd, ['update-ref', `refs/heads/${branch}`, copiedHead]);
        }
        await runGitOrThrow(cwd, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
    }
    if (copiedHead) await runGitOrThrow(cwd, ['reset', '--mixed', '--quiet']);
}

async function removeUnchangedTrackedFiles(root: string, paths: readonly string[]): Promise<void> {
    const files = readRepositoryFileSystem();
    for (let index = 0; index < paths.length; index += REMOVAL_BATCH_SIZE) {
        await Promise.all(paths.slice(index, index + REMOVAL_BATCH_SIZE).map(async path => await files.rm(join(root, path), { force: true })));
    }
    const folders = new Set<string>();
    for (const path of paths) {
        for (let folder = dirname(path); folder !== '.' && !folders.has(folder); folder = dirname(folder)) folders.add(folder);
    }
    // Deepest first; a folder that still holds a kept file refuses and stays.
    for (const folder of [...folders].sort((left, right) => right.split('/').length - left.split('/').length)) {
        await files.rmdir(join(root, folder)).catch(() => undefined);
    }
}

/**
 * A copy replaced a folder that has its own Git repository. That repository stays: its commits, stashes, remotes and
 * linked checkouts exist nowhere else. It takes the copied HEAD, and a commit no branch would hold any more gets one.
 * Files that repository tracks unchanged leave the replaced folder, because its history has them; what remains there
 * is what nothing else holds. Safe to repeat after an interruption.
 */
export async function adoptReplacedGitRepository(input: Readonly<{ targetPath: string; previousTargetPath: string }>): Promise<void> {
    const files = readRepositoryFileSystem();
    const previousGitPath = join(input.previousTargetPath, '.git');
    const targetGitPath = join(input.targetPath, '.git');
    const previousGit = await lstatOrNull(previousGitPath);
    if (!previousGit) return;
    const previousIdentity = await inspectGitCheckoutIdentity({ cwd: input.previousTargetPath });

    if (!await lstatOrNull(targetGitPath)) {
        await files.rename(previousGitPath, targetGitPath);
        if (previousIdentity) await repairGitWorktreeAdminReference({ identity: previousIdentity, targetPath: input.targetPath });
        return;
    }
    if (!previousIdentity) throw new Error('The replaced Git repository could not be read');

    // A repository that names its own work tree elsewhere can't tell which of these files it holds.
    const ownsReplacedFolder = await files.realpath(previousIdentity.worktreePath).catch(() => null)
        === await files.realpath(input.previousTargetPath);
    // Without a clear answer every file stays; a deleted file shown again costs less than a changed one lost.
    const unchangedPaths = ownsReplacedFolder ? await readUnchangedTrackedPaths(input.previousTargetPath).catch(() => []) : [];
    await moveKeptRepositoryToCopiedHead({ ...input, previousIdentity });

    if (previousGit.isDirectory()) {
        const asidePath = join(previousGitPath, COPIED_REPOSITORY_NAME);
        await files.rm(asidePath, { recursive: true, force: true });
        await files.rename(targetGitPath, asidePath);
        try {
            await files.rename(previousGitPath, targetGitPath);
        } catch (error) {
            await files.rename(asidePath, targetGitPath);
            throw error;
        }
        await files.rm(join(targetGitPath, COPIED_REPOSITORY_NAME), { recursive: true, force: true });
    } else {
        await files.rm(targetGitPath, { recursive: true, force: true });
        await files.rename(previousGitPath, targetGitPath);
        if (isGitLinkedWorktreeIdentity(previousIdentity)) {
            // Git may have noted the set-aside folder as this checkout's place while it was asked there.
            await repairGitWorktreeAdminReference({ identity: { ...previousIdentity, registeredWorktreePath: '' }, targetPath: input.targetPath });
        }
    }
    await removeUnchangedTrackedFiles(input.previousTargetPath, unchangedPaths);
}

import { isAbsolute, resolve } from 'node:path';

import { isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import { buildWorktreeRelativePath } from '@happier-dev/plugin-sdk/scm';

import { repositoryBasename, repositoryDirname, repositoryJoin } from '../repositoryPath.js';
import { runScmCommand, type ScmExecResult } from '../runtime.js';
import { readRepositoryFileSystem } from '../repositoryFileSystem.js';
import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { gitPullRequestMergeBaseKey } from './gitPullRequestMergeBaseKey.js';
import { resolveGitWorktreeRemoteBase } from './gitWorktreeRemoteBase.js';
import { withGitWorktreeMutation } from './worktreeMutationQueue.js';
import { copyWorktreeIncludeFiles, type WorktreeIncludeCopySummary } from './worktreeInclude.js';
import { fetchGitWorktreeRemoteBase } from './fetchGitWorktreeRemoteBase.js';

/**
 * The one place this package runs `git worktree add`.
 *
 * Two callers create worktrees for entirely different product reasons — the
 * user-facing `scm.worktree.create` operation and the workspace-checkout
 * materializer the pull-request preparation path realizes through — and both
 * previously carried their own argument builder, their own invocation, their
 * own "already exists" string test and their own suffixed-name fallback. That
 * is one concept with two owners: a flag added for one caller silently did not
 * apply to the other, and the two `already exists` tests did not even agree on
 * case.
 *
 * What stays with each caller is what genuinely differs: which directory it
 * prepares first, how it validates its own request, and how it maps a failure
 * into its own response shape. Only the git invocation and the naming policy
 * live here.
 */

export type GitWorktreeBranchModeV1 = 'new' | 'existing';

const GIT_WORKTREE_ADD_TIMEOUT_MS = 60_000;

/**
 * The worktree path is always passed after `--`, and a base ref always last, so
 * a name that begins with a dash can never be read as an option. `existing`
 * checks out a branch that already exists rather than creating one, which is
 * why it carries no base ref: the branch's own tip is the base. A new branch
 * follows a remote's branch only when it carries the same name; otherwise Git
 * would make its base the place its commits are pushed to.
 */
export function buildGitWorktreeAddArgs(params: Readonly<{
    branchName: string;
    worktreePath: string;
    branchMode: GitWorktreeBranchModeV1;
    baseRef?: string | null;
    force?: boolean;
    noCheckout?: boolean;
}>): string[] {
    if (params.branchMode === 'existing') {
        return ['worktree', 'add', ...(params.force ? ['--force'] : []), ...(params.noCheckout ? ['--no-checkout'] : []), '--', params.worktreePath, params.branchName];
    }

    const startsFromOtherBranch = params.baseRef?.includes('/') === true && params.baseRef.slice(params.baseRef.indexOf('/') + 1) !== params.branchName;
    const args = ['worktree', 'add', ...(params.force ? ['--force'] : []), ...(params.noCheckout ? ['--no-checkout'] : []), ...(startsFromOtherBranch ? ['--no-track'] : []), '-b', params.branchName, '--', params.worktreePath];
    if (params.baseRef) args.push(params.baseRef);
    return args;
}

export type GitWorktreeAddResult = ScmExecResult & Readonly<{
    worktreeInclude?: WorktreeIncludeCopySummary;
}>;

/** Worktrees whose `git worktree add` or included files are still running, by physical path. */
const settingUp = new Map<string, Promise<void>>();

/** The folder may not exist yet, so its parent decides. */
async function physicalWorktreePath(path: string): Promise<string> {
    const files = readRepositoryFileSystem();
    const physical = await files.realpath(path)
        .catch(async () => repositoryJoin(await files.realpath(repositoryDirname(path)), repositoryBasename(path)))
        .catch(() => path);
    return process.platform === 'win32' && !files.commandPaths ? physical.toLowerCase() : physical;
}

async function whileSettingUpGitWorktree<T>(path: string, setUp: () => Promise<T>): Promise<T> {
    const key = await physicalWorktreePath(path);
    let finish!: () => void;
    const finished = new Promise<void>(resolve => { finish = resolve; });
    settingUp.set(key, finished);
    try { return await setUp(); }
    finally { finish(); if (settingUp.get(key) === finished) settingUp.delete(key); }
}

/** Git lists a worktree before its files are complete. True after waiting for one; then look again, it may be gone. */
export async function waitForGitWorktreeSetup(path: string, signal?: AbortSignal): Promise<boolean> {
    const finished = settingUp.size > 0 ? settingUp.get(await physicalWorktreePath(path)) : undefined;
    if (!finished) return false;
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
        const cancel = () => reject(signal?.reason);
        signal?.addEventListener('abort', cancel, { once: true });
        void finished.then(() => { signal?.removeEventListener('abort', cancel); resolve(); });
    });
    return true;
}

/**
 * Runs the add from the repository root, so a relative worktree path resolves
 * against the repository rather than the daemon's own working directory.
 */
export async function runGitWorktreeAdd(input: Readonly<{
    repoRoot: string;
    includeSourceRoot?: string;
    worktreePath: string;
    branchName: string;
    branchMode: GitWorktreeBranchModeV1;
    baseRef?: string | null;
    force?: boolean;
    noCheckout?: boolean;
    signal?: AbortSignal;
}>): Promise<GitWorktreeAddResult> {
    if (input.branchMode === 'new') {
        await fetchGitWorktreeRemoteBase({ cwd: input.repoRoot, baseRef: input.baseRef, signal: input.signal });
    }
    const paths = readRepositoryFileSystem().commandPaths;
    const worktreePath = paths && isAbsolute(input.worktreePath)
        ? paths.toCommandPath(input.worktreePath)
        : input.worktreePath;
    const resolvedWorktreePath = isAbsolute(input.worktreePath)
        ? input.worktreePath
        : resolve(input.repoRoot, input.worktreePath);
    // Git lists the worktree as soon as the add returns, so a removal must wait for the files that follow.
    return withGitWorktreeMutation(input.repoRoot, () => whileSettingUpGitWorktree(resolvedWorktreePath, async () => {
        input.signal?.throwIfAborted();
        const result = await runScmCommand({
            bin: 'git',
            cwd: input.repoRoot,
            args: buildGitWorktreeAddArgs({
                branchName: input.branchName,
                worktreePath,
                branchMode: input.branchMode,
                baseRef: input.baseRef ?? null,
                force: input.force,
                noCheckout: input.noCheckout,
            }),
            signal: input.signal,
            timeoutMs: GIT_WORKTREE_ADD_TIMEOUT_MS,
            env: buildScmNonInteractiveEnv(),
        });
        if (!result.success) return result;
        if (input.branchMode === 'new') {
            // The checkout is already usable. A refusal to save a PR preference cannot fail it.
            await rememberGitWorktreeBase(input).catch(() => undefined);
        }
        await hideManagedWorktreesFromChanges(input.repoRoot, input.worktreePath);
        if (input.noCheckout) return result;
        let worktreeInclude: WorktreeIncludeCopySummary | undefined;
        try {
            worktreeInclude = await copyWorktreeIncludeFiles({
                repoRoot: input.includeSourceRoot ?? input.repoRoot,
                worktreePath: resolvedWorktreePath,
            });
        } catch {
            worktreeInclude = {
                copiedPaths: [],
                skippedPaths: [],
                refusedPaths: [{ path: '.worktreeinclude', reason: 'copy_failed' }],
            };
        }
        return worktreeInclude ? { ...result, worktreeInclude } : result;
    }));
}

/**
 * Happier's own worktree folder sits inside the repository, so Git would list it among the person's changes and a
 * Review would read it. An ignore file inside that folder hides it, itself included, without editing their Git files.
 * Best effort: a worktree is worth more than a tidy change list.
 */
async function hideManagedWorktreesFromChanges(repoRoot: string, worktreePath: string): Promise<void> {
    const managedParent = repositoryJoin(repoRoot, ...buildWorktreeRelativePath('').split('/'));
    const absoluteWorktreePath = isAbsolute(worktreePath) ? worktreePath : resolve(repoRoot, worktreePath);
    if (!isCanonicalAbsolutePathInsideRoot(managedParent, absoluteWorktreePath)) return;
    await readRepositoryFileSystem()
        .writeExclusiveFile(repositoryJoin(managedParent, '.gitignore'), '*\n').catch(() => undefined);
}

/**
 * The single failure git reports when either the branch or the directory is
 * taken, and the only failure a suffixed retry may answer. Matched
 * case-insensitively because git's wording differs between the branch and the
 * path collision.
 */
export function isGitWorktreeAlreadyExistsFailure(value: unknown): boolean {
    const message = value instanceof Error ? value.message : String(value ?? '');
    return message.toLowerCase().includes('already exists');
}

/**
 * How many names one create may try before it reports the collision. The first
 * attempt is the requested name itself.
 */
export const GIT_WORKTREE_NAME_ATTEMPT_LIMIT = 4;

/** `feature`, then `feature-2`, `feature-3`, `feature-4`. */
export function gitWorktreeNameForAttempt(branchName: string, attempt: number): string {
    return attempt <= 1 ? branchName : `${branchName}-${attempt}`;
}

async function rememberGitWorktreeBase(input: Readonly<{
    repoRoot: string;
    baseRef?: string | null;
    branchName: string;
}>): Promise<void> {
    const base = await resolveGitWorktreeRemoteBase({ cwd: input.repoRoot, baseRef: input.baseRef });
    if (!base || base.branch === input.branchName) return;
    await runScmCommand({
        bin: 'git', cwd: input.repoRoot,
        args: ['config', '--local', gitPullRequestMergeBaseKey(input.branchName), base.branch],
        env: buildScmNonInteractiveEnv(),
    });
}

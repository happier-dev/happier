import { buildScmNonInteractiveEnv } from './providers/shared/nonInteractiveEnv.js';
import { readRepositoryFileSystem } from './repositoryFileSystem.js';
import { repositoryJoin } from './repositoryPath.js';
import { runScmCommand } from './runtime.js';

// Git 2.36+ detects present skip-worktree files in sparse mode. Keep the index unchanged.
export const GIT_WORKTREE_REMOVAL_STATUS_OPTIONS = [
    '--no-optional-locks', '-c', 'core.sparseCheckout=true', '-c', 'sparse.expectFilesOutsideOfPatterns=false',
] as const;

/** Removal without force: Git's own last check stands, and counts new files also when the person's settings hide them. */
export function gitWorktreeRemoveUnforcedArgs(path: string): string[] {
    return [...GIT_WORKTREE_REMOVAL_STATUS_OPTIONS, '-c', 'status.showUntrackedFiles=all', 'worktree', 'remove', '--', path];
}

export const GIT_ASSUME_UNCHANGED_INDEX_ARGS = ['ls-files', '-v', '-z', '--deduplicate'] as const;

/** In `git ls-files -v`, lowercase tags mean assume-unchanged. */
export function parseGitAssumeUnchangedPaths(stdout: string): string[] {
    return stdout.split('\0').filter(record => /^[a-z] /u.test(record)).map(record => record.slice(2));
}

/** Count present files Git did not check, excluding paths status already reported. */
export async function countGitAssumeUnchangedFiles(input: Readonly<{
    cwd: string;
    reportedPaths?: ReadonlySet<string>;
    signal?: AbortSignal;
}>): Promise<number | null> {
    const { cwd, reportedPaths, signal } = input;
    const listed = await runScmCommand({ bin: 'git', cwd, args: [...GIT_ASSUME_UNCHANGED_INDEX_ARGS],
        env: buildScmNonInteractiveEnv(), signal });
    if (!listed.success || listed.outputLimitExceeded) return null;
    const files = readRepositoryFileSystem();
    let count = 0;
    for (const path of parseGitAssumeUnchangedPaths(listed.stdout)) {
        if (reportedPaths?.has(path)) continue;
        try {
            await files.lstat(repositoryJoin(cwd, path));
            count += 1;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== 'ENOENT' && code !== 'ENOTDIR') return null;
        }
    }
    return count;
}

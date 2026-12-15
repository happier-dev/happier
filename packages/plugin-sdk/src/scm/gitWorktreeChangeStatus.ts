/**
 * The status read that decides a Git checkout's changes. The host's change fingerprint runs it, and the
 * Git backend counts a checkout's changes and lists its unsaved work from the same output: porcelain v2,
 * every untracked file, and submodule edits whatever the checkout configures.
 */
export const GIT_WORKTREE_CHANGES_STATUS_ARGS: readonly string[] = Object.freeze([
    'status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all', '--ignore-submodules=none',
]);

export * from './activate.js';
export * from './capabilities.js';
export { resolveGitAdminPath, resolveGitCommonDirPath } from './checkoutIdentity.js';
export { GIT_ASSUME_UNCHANGED_INDEX_ARGS, GIT_WORKTREE_REMOVAL_STATUS_OPTIONS, parseGitAssumeUnchangedPaths } from './worktreeRemovalIndex.js';
export * from './manifest.js';
export { GIT_SCM_COMMAND } from './installables/gitInstallable.js';
export { PLUGIN_MANIFEST as manifest } from './manifest.js';
export { captureGitCommitSelectionTree } from './operations/commitSelection.js';

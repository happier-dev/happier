import { GIT_WORKTREE_CHANGES_STATUS_ARGS } from '@happier-dev/plugin-sdk/scm/git';

import type { ParsedGitStatusV2Z } from './statusParser.js';

/**
 * A checkout's own read when nobody needs every untracked file: the same status, with Git's default
 * untracked listing, which already names an untracked directory once.
 */
export const GIT_WORKTREE_OWN_CHANGES_STATUS_ARGS: readonly string[] = Object.freeze(
    GIT_WORKTREE_CHANGES_STATUS_ARGS.map(arg => (arg === '--untracked-files=all' ? '--untracked-files=normal' : arg)));

/** Changed tracked entries and untracked paths, as `parseGitStatusPorcelainV2Z` reads them. */
export type GitStatusChanges = Pick<ParsedGitStatusV2Z, 'files' | 'notAdded'>;

/** Directories above the untracked paths; whether the index has anything inside each decides how Git lists it. */
export function listUntrackedParentDirectories(changes: GitStatusChanges): Set<string> {
    const directories = new Set<string>();
    for (const path of changes.notAdded) {
        for (let slash = path.indexOf('/'); slash > 0 && slash < path.length - 1; slash = path.indexOf('/', slash + 1)) {
            directories.add(path.slice(0, slash));
        }
    }
    return directories;
}

/**
 * Counts changes the way Git lists them by default: each tracked entry once, and an untracked directory
 * with nothing tracked inside it once. Without `isTrackedDirectory`, the listing is Git's default one.
 */
export function countGitStatusChanges(changes: GitStatusChanges, isTrackedDirectory?: (directory: string) => boolean): number {
    if (!isTrackedDirectory) return changes.files.length + changes.notAdded.length;
    const entries = new Set<string>();
    for (const path of changes.notAdded) {
        let entry = path;
        for (let slash = path.indexOf('/'); slash > 0 && slash < path.length - 1; slash = path.indexOf('/', slash + 1)) {
            if (!isTrackedDirectory(path.slice(0, slash))) { entry = path.slice(0, slash + 1); break; }
        }
        entries.add(entry);
    }
    return changes.files.length + entries.size;
}

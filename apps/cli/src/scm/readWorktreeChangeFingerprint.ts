import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

import { GIT_WORKTREE_CHANGES_STATUS_ARGS } from '@happier-dev/plugin-sdk/scm/git';

import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';

import { runScmCommand } from './runtime';
import { hashWorkspaceFile } from './workspace/workspaceExportPackaging/hashWorkspaceFile';

/**
 * An unavailable fingerprint always means "changed" to callers: review again,
 * never skip or refuse work because SCM could not supply a fingerprint.
 */
export type WorktreeChangeFingerprintResult =
    | Readonly<{ kind: 'available'; fingerprint: string; statusHiddenPaths?: readonly string[] }>
    | Readonly<{ kind: 'unavailable' }>;

function extractPathAfterSpaces(record: string, spaceCount: number): string | null {
    let cursor = 0;
    for (let i = 0; i < spaceCount; i += 1) {
        const nextSpace = record.indexOf(' ', cursor);
        if (nextSpace < 0) return null;
        cursor = nextSpace + 1;
    }
    return cursor < record.length ? record.slice(cursor) : null;
}

/**
 * Extract every worktree-divergent or untracked path directly from
 * the shared change status (`GIT_WORKTREE_CHANGES_STATUS_ARGS`),
 * avoiding redundant full-index `git diff --name-only` and full-tree `git ls-files --others` spawns.
 */
function extractPendingPathsFromPorcelainV2(stdout: string, includeStaged = false): string[] {
    const records = stdout.split('\0');
    const paths = new Set<string>();
    for (let i = 0; i < records.length; i += 1) {
        const record = records[i];
        if (!record) continue;
        const kind = record[0];
        if (kind === '#') continue;
        if (kind === '?') {
            const path = record.slice(2);
            if (path) paths.add(path);
            continue;
        }
        if (kind === '1') {
            const worktreeStatus = record[3];
            const sub = record.slice(5, 9);
            const dirtySubmodule = sub[0] === 'S' && (sub[2] === 'M' || sub[3] === 'U');
            if (worktreeStatus !== '.' || dirtySubmodule || (includeStaged && record[2] !== '.')) {
                const path = extractPathAfterSpaces(record, 8);
                if (path) paths.add(path);
            }
            continue;
        }
        if (kind === 'u') {
            const path = extractPathAfterSpaces(record, 10);
            if (path) paths.add(path);
            continue;
        }
        if (kind === '2') {
            // A rename or copy: the next record is its original path.
            const worktreeStatus = record[3];
            if (worktreeStatus !== '.' || (includeStaged && record[2] !== '.')) {
                const path = extractPathAfterSpaces(record, 9);
                if (path) paths.add(path);
            }
            i += 1;
        }
    }
    return [...paths].sort();
}

/** The checkout's change status, or `undefined` when Git can't answer. */
export async function readWorktreeChangeStatus(
    cwd: string,
    options?: Readonly<{ includeSkippedEdits?: boolean }>,
): Promise<string | undefined> {
    // Porcelain v2 always emits repo-root-relative paths regardless of cwd, and already
    // covers worktree edits, unmerged files, dirty submodules, and all untracked entries.
    const prefix = options?.includeSkippedEdits
        ? (await import('@happier-dev/plugins-scm-git')).GIT_WORKTREE_REMOVAL_STATUS_OPTIONS
        : [];
    const status = await runScmCommand({ bin: 'git', cwd, args: [...prefix, ...GIT_WORKTREE_CHANGES_STATUS_ARGS] });
    return status.success ? status.stdout : undefined;
}

/** Names the pending paths for a refusal using the same Git status as the review. */
export async function readWorktreeChangePaths(cwd: string): Promise<string[]> {
    const status = await readWorktreeChangeStatus(cwd);
    // Git lists new files last; a refusal shows only the first few, so they come first here.
    return status === undefined ? [] : extractPendingPathsFromPorcelainV2(status, true).reverse();
}

export async function readWorktreeChangeFingerprint(
    cwd: string,
    options?: Readonly<{
        /** Set when the caller knows `cwd` is the checkout's own root. */
        isCheckoutRoot?: boolean;
        /** The checkout's status, when the caller already read it with `readWorktreeChangeStatus`. */
        status?: string;
        /** Storage deletion reviews also cover tracked paths that Git status skips. */
        includeStatusHiddenPaths?: boolean;
    }>,
): Promise<WorktreeChangeFingerprintResult> {
    try {
        const status = options?.status ?? await readWorktreeChangeStatus(cwd, { includeSkippedEdits: options?.includeStatusHiddenPaths });
        if (status === undefined) return { kind: 'unavailable' };

        const hash = createHash('sha256').update(JSON.stringify(status));
        const paths = new Set(extractPendingPathsFromPorcelainV2(status));
        if (paths.size === 0 && !options?.includeStatusHiddenPaths) {
            return { kind: 'available', fingerprint: `sha256:${hash.digest('hex')}` };
        }

        // Relative to the request's cwd: a placed Session's Git reports the target's own absolute paths,
        // which this Machine's path space (the workspace source's addressing) does not contain.
        let repoRoot = cwd;
        if (!options?.isCheckoutRoot) {
            const root = await runScmCommand({ bin: 'git', cwd, args: ['rev-parse', '--show-cdup'] });
            if (!root.success) return { kind: 'unavailable' };
            // Remove Git's line terminator only: spaces/newlines can belong to the directory name.
            repoRoot = resolve(cwd, root.stdout.replace(/\n$/, ''));
        }

        const unreportedIndexPaths = new Set<string>();
        if (options?.includeStatusHiddenPaths) {
            const { GIT_ASSUME_UNCHANGED_INDEX_ARGS, parseGitAssumeUnchangedPaths } = await import('@happier-dev/plugins-scm-git');
            const index = await runScmCommand({ bin: 'git', cwd: repoRoot, args: [...GIT_ASSUME_UNCHANGED_INDEX_ARGS] });
            if (!index.success || index.outputLimitExceeded) return { kind: 'unavailable' };
            const reportedPaths = new Set(extractPendingPathsFromPorcelainV2(status, true));
            for (const path of parseGitAssumeUnchangedPaths(index.stdout)) {
                if (!reportedPaths.has(path)) unreportedIndexPaths.add(path);
                paths.add(path);
            }
        }
        const entries = await mapWithConcurrency([...paths].sort(), 16, async relativePath => {
            const filePath = join(repoRoot, relativePath);
            // Git ran where the workspace lives (the admitted source); its entries are read there too.
            const info = await currentWorkspaceSource().lstat(filePath).catch((error: unknown) => {
                if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
                throw error;
            });
            if (info === null) {
                return [relativePath, 'absent'] as const;
            } else if (info.isSymbolicLink()) {
                return [relativePath, 'symlink', await currentWorkspaceSource().readlink(filePath)] as const;
            } else if (info.isFile()) {
                return [relativePath, 'file', info.mode & 0o111, await hashWorkspaceFile({ filePath })] as const;
            } else {
                // Git can list a nested repository/submodule as a directory. Its status
                // does not describe every nested edit, so never claim an unchanged tree.
                return null;
            }
        });
        const statusHiddenPaths: string[] = [];
        for (const entry of entries) {
            if (entry === null) return { kind: 'unavailable' };
            if (unreportedIndexPaths.has(entry[0])) {
                if (entry[1] === 'absent') continue;
                statusHiddenPaths.push(entry[0]);
            }
            hash.update(JSON.stringify(entry));
        }
        return { kind: 'available', fingerprint: `sha256:${hash.digest('hex')}`,
            ...(statusHiddenPaths.length > 0 ? { statusHiddenPaths } : {}) };
    } catch {
        // Missing/unreadable content or SCM failure must not suppress a fresh review.
        return { kind: 'unavailable' };
    }
}

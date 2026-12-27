import { constants } from 'node:fs';
import { copyFile, stat, unlink, utimes } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export type GitTemporaryIndexCommand = Readonly<{
    cwd: string;
    args: readonly string[];
    stdin?: string;
    env?: Record<string, string | undefined>;
}>;

export type GitTemporaryIndexCommandResult = Readonly<{
    success: boolean;
    stdout: string;
    stderr: string;
    exitCode: number;
}>;

export type GitTemporaryIndexCommandAdapter = (
    input: GitTemporaryIndexCommand,
) => Promise<GitTemporaryIndexCommandResult>;

export type GitTemporaryIndexSeed =
    | Readonly<{ kind: 'empty' }>
    | Readonly<{ kind: 'tree'; treeOid: string }>
    /**
     * `expandSplitIndex: false` skips the `update-index --no-split-index` process. Only for an index
     * that lives for one short operation whose writes pass `-c core.splitIndex=false`: the shared
     * index it reads is in use, so Git keeps it, and the first write drops the link.
     */
    | Readonly<{ kind: 'current-index'; expandSplitIndex?: false }>;

export type GitTemporaryIndex = Readonly<{
    indexPath: string;
    env: Record<string, string>;
    cleanup: () => Promise<void>;
}>;

export type GitTemporaryIndexFileSystem = Readonly<{
    copyFileExclusive(from: string, to: string): Promise<Readonly<{ atime: Date; mtime: Date }>>;
    setFileTimes(path: string, atime: Date, mtime: Date): Promise<void>;
    unlink(path: string): Promise<void>;
}>;

const FICLONE_FALLBACK_ERROR_CODES: ReadonlySet<string> = new Set([
    'EXDEV',
    'ENOTSUP',
    'EOPNOTSUPP',
    'ENOSYS',
    'EINVAL',
    'EPERM',
]);

function isFicloneFallbackError(error: unknown): boolean {
    const code = error && typeof error === 'object' && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined;
    return typeof code === 'string' && FICLONE_FALLBACK_ERROR_CODES.has(code);
}

/**
 * Copies a file exclusively (`COPYFILE_EXCL`), attempting copy-on-write reflink
 * (`COPYFILE_FICLONE`) first and falling back cleanly to plain `COPYFILE_EXCL`
 * when the filesystem or OS rejects reflink flags.
 */
export async function copyFileExclusiveWithReflink(
    from: string,
    to: string,
    copyFileImpl: (src: string, dest: string, mode?: number) => Promise<void> = copyFile,
): Promise<void> {
    const ficloneFlag = constants.COPYFILE_FICLONE ?? 0;
    if (ficloneFlag === 0) {
        await copyFileImpl(from, to, constants.COPYFILE_EXCL);
        return;
    }
    try {
        await copyFileImpl(from, to, constants.COPYFILE_EXCL | ficloneFlag);
    } catch (error) {
        if (!isFicloneFallbackError(error)) throw error;
        await copyFileImpl(from, to, constants.COPYFILE_EXCL);
    }
}

const localIndexFileSystem: GitTemporaryIndexFileSystem = {
    async copyFileExclusive(from, to) {
        const { atime, mtime } = await stat(from);
        await copyFileExclusiveWithReflink(from, to);
        return { atime, mtime };
    },
    setFileTimes: utimes,
    unlink,
};

export type GitTemporaryIndexFailure = Readonly<{
    success: false;
    error: string;
    commandResult?: GitTemporaryIndexCommandResult;
}>;

export async function resolveGitIndexPath(input: Readonly<{
    cwd: string;
    runGit: GitTemporaryIndexCommandAdapter;
    fromCommandPath?: (path: string) => string;
}>): Promise<Readonly<{ success: true; indexPath: string }> | GitTemporaryIndexFailure> {
    const result = await input.runGit({ cwd: input.cwd, args: ['rev-parse', '--git-path', 'index'] });
    const rawPath = result.stdout.trim();
    if (!result.success || !rawPath) {
        return { success: false, error: result.stderr || 'Failed to resolve repository index path', commandResult: result };
    }
    return { success: true, indexPath: isAbsolute(rawPath) ? input.fromCommandPath?.(rawPath) ?? rawPath : resolve(input.cwd, rawPath) };
}

export async function createGitTemporaryIndex(input: Readonly<{
    cwd: string;
    runGit: GitTemporaryIndexCommandAdapter;
    seed: GitTemporaryIndexSeed;
    /** The repository index path the caller already resolved (`rev-parse --git-path index`). */
    indexPath?: string;
    fromCommandPath?: (path: string) => string;
    fileSystem?: GitTemporaryIndexFileSystem;
}>): Promise<Readonly<{ success: true; tempIndex: GitTemporaryIndex }> | GitTemporaryIndexFailure> {
    const sourceIndex = input.indexPath
        ? { success: true as const, indexPath: input.indexPath }
        : await resolveGitIndexPath(input);
    if (!sourceIndex.success) return sourceIndex;
    // Index contents are repository data. Keep the isolated file under the
    // same admitted checkout permissions, rather than a daemon-private home.
    const indexPath = join(dirname(sourceIndex.indexPath), `happier-index-${randomUUID()}`);
    const env = { GIT_INDEX_FILE: indexPath };
    const fileSystem = input.fileSystem ?? localIndexFileSystem;
    const cleanup = async () => {
        for (const ownedPath of [indexPath, `${indexPath}.lock`]) {
            try { await fileSystem.unlink(ownedPath); }
            catch (error) {
                if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
            }
        }
    };
    const failInitialization = async (error: string, commandResult?: GitTemporaryIndexCommandResult): Promise<GitTemporaryIndexFailure> => {
        try {
            await cleanup();
        } catch (cleanupError) {
            error += `\nTemporary Git index cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`;
        }
        return { success: false, error, ...(commandResult ? { commandResult } : {}) };
    };
    try {
        let initializeEmpty = input.seed.kind === 'empty';
        if (input.seed.kind === 'current-index') {
            let sourceIndexTimes: { atime: Date; mtime: Date } | undefined;
            try {
                sourceIndexTimes = await fileSystem.copyFileExclusive(sourceIndex.indexPath, indexPath);
            } catch (error) {
                if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
                initializeEmpty = true;
            }
            if (!initializeEmpty && sourceIndexTimes && input.seed.kind === 'current-index' && input.seed.expandSplitIndex === false) {
                await fileSystem.setFileTimes(indexPath, sourceIndexTimes.atime, sourceIndexTimes.mtime);
            } else if (!initializeEmpty && sourceIndexTimes) {
                // A snapshot must not depend on a shared-index file Git can retire.
                const result = await input.runGit({ cwd: input.cwd, args: ['update-index', '--no-split-index'], env });
                if (!result.success) {
                    return failInitialization(result.stderr || 'Failed to snapshot repository index', result);
                }
                // Git uses the index timestamp to detect racy-clean entries.
                // Copying and expanding it must not make same-stat edits look clean.
                await fileSystem.setFileTimes(indexPath, sourceIndexTimes.atime, sourceIndexTimes.mtime);
            }
        }
        if (input.seed.kind === 'tree' || initializeEmpty) {
            const result = await input.runGit({
                cwd: input.cwd,
                args: input.seed.kind === 'tree' ? ['read-tree', input.seed.treeOid] : ['read-tree', '--empty'],
                env,
            });
            if (!result.success) {
                return failInitialization(result.stderr || 'Failed to initialize temporary Git index', result);
            }
        }
        return { success: true, tempIndex: { indexPath, env, cleanup } };
    } catch (error) {
        return failInitialization(error instanceof Error ? error.message : String(error));
    }
}

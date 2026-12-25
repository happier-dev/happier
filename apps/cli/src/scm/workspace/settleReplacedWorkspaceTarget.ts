import { lstat, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';

import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { logger } from '@/ui/logger';
import type { ScmBackendRegistry } from '../registry';

/** The copy stands; some of what the folder held before could not be put back and waits beside it. */
export const PREVIOUS_FILES_SET_ASIDE_ERROR_CODE = 'workspace_previous_files_set_aside';

export const previousFilesSetAsideError = (message: string) => Object.assign(new Error(message), { code: PREVIOUS_FILES_SET_ASIDE_ERROR_CODE });

/** Also when another computer said it: the copy or link it belongs to is made and goes on. */
export const isPreviousFilesSetAside = (error: unknown): boolean => readRpcErrorCode(error) === PREVIOUS_FILES_SET_ASIDE_ERROR_CODE
    || (error as { code?: unknown } | null)?.code === PREVIOUS_FILES_SET_ASIDE_ERROR_CODE;

/** Read only when a replaced folder really waits: most copies leave none. */
export type ReplacedWorkspaceTargetRegistry = ScmBackendRegistry | (() => Promise<ScmBackendRegistry>);

const lstatOrNull = async (path: string) => await lstat(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
});

/**
 * Moves back, by rename, every entry whose path the copy did not bring. The copy's own path wins over a file of the
 * same name. Returns whether something is left that must not be deleted: an entry that could not be moved, a file where
 * the copy has a folder or the reverse, or a repository beside the copied one.
 */
async function moveUncopiedEntriesBack(input: Readonly<{
    from: string;
    to: string;
    isRepositoryEntry(name: string): boolean;
}>): Promise<boolean> {
    let left = false;
    for (const name of await readdir(input.from)) {
        const from = join(input.from, name);
        const to = join(input.to, name);
        try {
            const [previous, copied] = await Promise.all([lstat(from), lstatOrNull(to)]);
            if (!copied) await rename(from, to);
            else if (input.isRepositoryEntry(name) || previous.isDirectory() !== copied.isDirectory()) left = true;
            else if (previous.isDirectory()) left = await moveUncopiedEntriesBack({ ...input, from, to }) || left;
        } catch (error) {
            logger.debug('[workspace] A previous entry stays in the folder set aside', { code: (error as NodeJS.ErrnoException).code });
            left = true;
        }
    }
    return left;
}

/**
 * Settles the folder a committed copy replaced: its repository first, through the SCM owner, then its files. Runs only
 * after the commit is recorded and may be repeated after an interruption, so it never needs the replaced folder whole.
 */
export async function settleReplacedWorkspaceTarget(input: Readonly<{
    targetPath: string;
    previousTargetPath: string;
    /** Absent when the replacement was asked for as exact: then only its repository stays. */
    keepsUncopiedFiles?: boolean;
    registry?: ReplacedWorkspaceTargetRegistry;
    /** The repository of a native guest is reached by its controller, not from here. */
    repositoryIsRemote?: boolean;
    removePreviousTarget(path: string): Promise<void>;
}>): Promise<void> {
    if (!await lstatOrNull(input.previousTargetPath)) return;
    if ((await readdir(input.previousTargetPath)).length === 0) return await input.removePreviousTarget(input.previousTargetPath);
    const { isAdministrativeWorkspacePathWithScmWorkspace, reconcilePostMaterializationWithScmWorkspace } = await import('../workspace');
    const { runWithScmBackendRegistryLease } = await import('../scmBackendCatalog');
    const settle = async (registry: ScmBackendRegistry) => {
        // A native guest may have no SCM plugin to ask, and two repositories must never be merged file by file.
        const isRepositoryEntry = (name: string) => name === '.git' || name === '.sl'
            || isAdministrativeWorkspacePathWithScmWorkspace({ relativePath: name, registry });
        if (!input.repositoryIsRemote) {
            await reconcilePostMaterializationWithScmWorkspace({
                targetPath: input.targetPath, previousTargetPath: input.previousTargetPath, registry,
            }).catch((error: unknown) => {
                logger.warnLocalFile('[workspace] The replaced repository could not be kept in place', { error: error instanceof Error ? error.message : String(error) });
            });
        }
        if (input.keepsUncopiedFiles) {
            return await moveUncopiedEntriesBack({ from: input.previousTargetPath, to: input.targetPath, isRepositoryEntry });
        }
        return (await readdir(input.previousTargetPath)).some(isRepositoryEntry);
    };
    const { registry } = input;
    const left = await (async () => await runWithScmBackendRegistryLease(
        typeof registry === 'function' ? await registry() : registry, settle,
    ))().catch((error: unknown) => {
        // Without the SCM owner nobody can tell a repository from files, so nothing is moved or deleted.
        logger.warnLocalFile('[workspace] A replaced folder could not be settled', { error: error instanceof Error ? error.message : String(error) });
        return true;
    });
    if (left) {
        throw previousFilesSetAsideError(`Some files that were in ${input.targetPath} before could not be put back. Nothing was deleted: they are in ${input.previousTargetPath}.`);
    }
    await input.removePreviousTarget(input.previousTargetPath);
}

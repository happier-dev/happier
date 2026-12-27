import { WorkspaceManifestRelativePathSchema } from '@happier-dev/protocol/workspaces/manifestSchema';
import { workspacePathApi } from '@/workspaces/source/workspaceSource';

import type { ScmWorkspaceIntegrationWorkspaceExportTransferEntry } from './workspaceExportArtifacts';
import { normalizeWorkspacePath } from './workspaceExportPackaging/normalizeWorkspacePath';
import { buildNonPortableWorkspacePathError } from './workspaceTransferErrors';

const WORKSPACE_EXPORT_FALLBACK_READDIR_CONCURRENCY = 32;

type DirentLike = Readonly<{
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
}>;

export type ReadWorkspaceExportDirectory = (path: string) => Promise<readonly DirentLike[]>;

function compareCodeUnits(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

export function isIgnorableWorkspaceExportAccessError(error: unknown): error is NodeJS.ErrnoException {
    return Boolean(
        error
        && typeof error === 'object'
        && 'code' in error
        && typeof (error as NodeJS.ErrnoException).code === 'string'
        && ['EACCES', 'EPERM', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? ''),
    );
}

export async function listWorkspaceExportFallbackEntries(params: Readonly<{
    root: string;
    prefix?: string;
    readDirectory: ReadWorkspaceExportDirectory;
}>): Promise<Readonly<{
    entries: readonly ScmWorkspaceIntegrationWorkspaceExportTransferEntry[];
    nonPortablePaths: readonly string[];
    unsupportedFilePaths: readonly string[];
    unreadableDirectoryPaths: readonly string[];
}>> {
    const entries: ScmWorkspaceIntegrationWorkspaceExportTransferEntry[] = [];
    const nonPortablePaths: string[] = [];
    const unsupportedFilePaths: string[] = [];
    const nativePath = workspacePathApi(params.root);
    const prefix = params.prefix ?? '';
    const pendingDirectories = [{ prefix, path: prefix ? nativePath.join(params.root, prefix) : params.root }];
    let queueHead = 0;
    let activeWorkers = 0;
    const unreadableDirectoryPaths: string[] = [];
    let hasError = false;
    let firstError: unknown = null;

    await new Promise<void>((resolve, reject) => {
        const pump = () => {
            if (hasError) {
                if (activeWorkers === 0) reject(firstError);
                return;
            }
            if (queueHead >= pendingDirectories.length && activeWorkers === 0) {
                resolve();
                return;
            }
            while (
                !hasError
                && activeWorkers < WORKSPACE_EXPORT_FALLBACK_READDIR_CONCURRENCY
                && queueHead < pendingDirectories.length
            ) {
                const { prefix: currentPrefix, path: directory } = pendingDirectories[queueHead]!;
                queueHead += 1;
                activeWorkers += 1;

                void (async () => {
                    try {
                        let directoryEntries: readonly DirentLike[];
                        try {
                            directoryEntries = await params.readDirectory(directory);
                        } catch (error) {
                            if (isIgnorableWorkspaceExportAccessError(error)) {
                                unreadableDirectoryPaths.push(currentPrefix);
                                return;
                            }
                            throw error;
                        }

                        for (const entry of directoryEntries) {
                            const relativePath = currentPrefix ? currentPrefix + '/' + entry.name : entry.name;
                            const isDirectory = entry.isDirectory();
                            if (!isDirectory && !entry.isFile() && !entry.isSymbolicLink()) {
                                unsupportedFilePaths.push(relativePath);
                                continue;
                            }
                            if (normalizeWorkspacePath(relativePath) !== relativePath) {
                                if (!WorkspaceManifestRelativePathSchema.safeParse(relativePath).success) {
                                    throw buildNonPortableWorkspacePathError(relativePath);
                                }
                                nonPortablePaths.push(relativePath);
                                continue;
                            }
                            const sourcePath = nativePath.join(directory, entry.name);
                            if (isDirectory) {
                                pendingDirectories.push({ prefix: relativePath, path: sourcePath });
                            } else {
                                entries.push({ relativePath, sourcePath });
                            }
                        }
                    } catch (error) {
                        if (!hasError) {
                            hasError = true;
                            firstError = error;
                        }
                    } finally {
                        activeWorkers -= 1;
                        pump();
                    }
                })();
            }
        };

        pump();
    });

    entries.sort((left, right) => compareCodeUnits(left.relativePath, right.relativePath));
    nonPortablePaths.sort(compareCodeUnits);
    unsupportedFilePaths.sort(compareCodeUnits);

    return { entries, nonPortablePaths, unsupportedFilePaths, unreadableDirectoryPaths };
}

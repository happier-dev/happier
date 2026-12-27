import { join } from 'node:path';

import type { ScmWorkspaceIntegrationWorkspaceExportTransferEntry } from './workspaceExportArtifacts';

const WORKSPACE_EXPORT_FALLBACK_READDIR_CONCURRENCY = 32;

type DirentLike = Readonly<{
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
}>;

export type ReadWorkspaceExportDirectory = (path: string) => Promise<readonly DirentLike[]>;

function normalizeRelativePath(value: string): string {
    return value.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
}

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
    unsupportedFilePaths: readonly string[];
    unreadableDirectoryPaths: readonly string[];
}>> {
    const entries: ScmWorkspaceIntegrationWorkspaceExportTransferEntry[] = [];
    const unsupportedFilePaths: string[] = [];
    const pendingDirectories: string[] = [params.prefix ?? ''];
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
                const currentPrefix = pendingDirectories[queueHead] ?? '';
                queueHead += 1;
                activeWorkers += 1;
                const directory = currentPrefix ? join(params.root, currentPrefix) : params.root;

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
                            const relativePath = normalizeRelativePath(
                                currentPrefix ? join(currentPrefix, entry.name) : entry.name,
                            );
                            if (!relativePath) continue;
                            if (entry.isDirectory()) {
                                pendingDirectories.push(relativePath);
                                continue;
                            }
                            if (entry.isFile() || entry.isSymbolicLink()) {
                                entries.push({ relativePath, sourcePath: join(params.root, relativePath) });
                            } else {
                                unsupportedFilePaths.push(relativePath);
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
    unsupportedFilePaths.sort(compareCodeUnits);

    return { entries, unsupportedFilePaths, unreadableDirectoryPaths };
}

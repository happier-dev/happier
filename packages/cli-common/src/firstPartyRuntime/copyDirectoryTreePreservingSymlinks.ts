import { copyFile, link, lstat, mkdir, readlink, readdir, stat, symlink } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';

import { toRuntimeFsPath } from './runtimeFsPath.js';

type SymlinkType = 'dir' | 'file' | 'junction' | undefined;

async function resolveSymlinkType(sourcePath: string, linkTarget: string): Promise<SymlinkType> {
    if (process.platform !== 'win32') {
        return undefined;
    }

    const targetInfo = await stat(toRuntimeFsPath(resolve(dirname(sourcePath), linkTarget))).catch(() => null);
    return targetInfo?.isDirectory() ? 'junction' : 'file';
}

async function copyDirectoryEntry(params: Readonly<{
    rootDir: string;
    sourcePath: string;
    destinationPath: string;
    hardLinkFiles?: boolean;
    shouldSkipRelativePath?: (relativePath: string) => boolean;
}>): Promise<void> {
    const relativePath = relative(params.rootDir, params.sourcePath) || '.';
    if (relativePath !== '.' && params.shouldSkipRelativePath?.(relativePath) === true) {
        return;
    }

    const info = await lstat(toRuntimeFsPath(params.sourcePath)).catch(() => null);
    if (!info) {
        return;
    }

    if (info.isSymbolicLink()) {
        const linkTarget = await readlink(toRuntimeFsPath(params.sourcePath));
        await mkdir(toRuntimeFsPath(dirname(params.destinationPath)), { recursive: true });
        await symlink(linkTarget, toRuntimeFsPath(params.destinationPath), await resolveSymlinkType(params.sourcePath, linkTarget));
        return;
    }

    if (info.isDirectory()) {
        await mkdir(toRuntimeFsPath(params.destinationPath), { recursive: true });
        const entries = await readdir(toRuntimeFsPath(params.sourcePath), { withFileTypes: true });
        for (const entry of entries) {
            if (!entry.name || entry.name === '.' || entry.name === '..') {
                continue;
            }
            await copyDirectoryEntry({
                rootDir: params.rootDir,
                sourcePath: join(params.sourcePath, entry.name),
                destinationPath: join(params.destinationPath, entry.name),
                hardLinkFiles: params.hardLinkFiles,
                shouldSkipRelativePath: params.shouldSkipRelativePath,
            });
        }
        return;
    }

    if (!info.isFile()) {
        return;
    }

    await mkdir(toRuntimeFsPath(dirname(params.destinationPath)), { recursive: true });
    const sourcePath = toRuntimeFsPath(params.sourcePath);
    const destinationPath = toRuntimeFsPath(params.destinationPath);
    if (params.hardLinkFiles) {
        try {
            await link(sourcePath, destinationPath);
            return;
        } catch (error) {
            const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
            switch (code) {
                case 'EXDEV':
                case 'EPERM':
                case 'ENOTSUP':
                case 'EOPNOTSUPP':
                case 'EMLINK':
                case 'ENOSYS':
                // Windows reports a volume without hard links this way.
                case 'EISDIR':
                    break;
                default:
                    throw error;
            }
        }
    }
    await copyFile(sourcePath, destinationPath);
}

export async function copyDirectoryTreePreservingSymlinks(params: Readonly<{
    sourceDir: string;
    destinationDir: string;
    hardLinkFiles?: boolean;
    shouldSkipRelativePath?: (relativePath: string) => boolean;
}>): Promise<void> {
    await copyDirectoryEntry({
        rootDir: params.sourceDir,
        sourcePath: params.sourceDir,
        destinationPath: params.destinationDir,
        hardLinkFiles: params.hardLinkFiles,
        shouldSkipRelativePath: params.shouldSkipRelativePath,
    });
}
